import type { DomainError, Publish, Scope, UnitOfWork } from '@starter/core';
import { retry } from '@starter/lib/retry';
import type { Result } from '@starter/lib/result';
import { currentTraceparent, traced } from '@starter/lib/tracing';
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { inbox, outbox } from './schema/platform.ts';

/** Any Drizzle Postgres database: node-postgres, Bun.SQL or another. The driver is the app's choice. */
export type Database = PgDatabase<PgQueryResultHKT, Record<string, never>>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** A transaction that row-level security sees as this tenant. */
export function inTenant<T>(db: Database, scope: Scope, work: (tx: Tx) => Promise<T>): Promise<T> {
	return traced('db.transaction', () =>
		db.transaction(async (tx) => {
			// `true` makes the settings end with the transaction, so a pooled connection never leaks them.
			await tx.execute(
				sql`select set_config('app.tenant_id', ${scope.tenantId}, true), set_config('app.user_id', ${scope.userId ?? ''}, true)`,
			);
			const result = await work(tx);
			// Past the deadline the caller has been answered with a failure, so nothing may commit.
			scope.signal?.throwIfAborted();
			return result;
		}),
	);
}

/** Serialization failure and deadlock: Postgres guarantees the transaction rolled back. */
const TRANSIENT = new Set(['40001', '40P01']);

/** True for a SQLSTATE that is safe to retry. How a driver reports its SQLSTATE is the runtime's business. */
export function isTransientState(state: unknown): boolean {
	return TRANSIENT.has(String(state));
}

/** The first `field` found on the error or, since Drizzle wraps what a driver throws, on its causes. */
export function sqlstateIn(error: unknown, field: string): unknown {
	for (let depth = 0; depth < 5 && typeof error === 'object' && error !== null; depth++) {
		const found = (error as Record<string, unknown>)[field];
		if (found !== undefined) return found;
		error = (error as { cause?: unknown }).cause;
	}
	return undefined;
}

/** Carries a refusal out of the transaction, which is how Drizzle is told to roll back. */
class Rollback extends Error {
	readonly result: unknown;
	constructor(result: unknown) {
		super('rollback');
		this.result = result;
	}
}

/** `build` gives a module its view of the transaction. Deadlocks are retried, so `work` may run again. */
export function unitOfWork<T>(
	db: Database,
	isTransient: (error: unknown) => boolean,
	build: (tx: Tx, scope: Scope) => T,
): UnitOfWork<T> {
	return {
		async run<V, E extends DomainError>(scope: Scope, work: (tx: T) => Promise<Result<V, E>>) {
			const attempt = () =>
				inTenant(db, scope, async (tx) => {
					const result = await work(build(tx, scope));
					if (!result.ok) throw new Rollback(result);
					return result;
				});
			try {
				return await retry(attempt, {
					attempts: 3,
					baseMs: 20,
					capMs: 200,
					isRetryable: isTransient,
				});
			} catch (error) {
				if (error instanceof Rollback) return error.result as Result<V, E>;
				throw error;
			}
		},
	};
}

export function publisher(tx: Tx, { tenantId }: Scope): Publish {
	return async (events) => {
		if (events.length === 0) return;
		const traceparent = currentTraceparent() ?? null;
		await tx.insert(outbox).values(events.map((event) => ({ ...event, tenantId, traceparent })));
	};
}

/** Inside the consumer's own transaction: true only the first time this message is seen. */
export async function firstDelivery(
	tx: Tx,
	consumer: string,
	messageId: string,
	{ tenantId }: Scope,
): Promise<boolean> {
	const rows = await tx
		.insert(inbox)
		.values({ consumer, messageId, tenantId })
		.onConflictDoNothing()
		.returning({ messageId: inbox.messageId });
	return rows.length > 0;
}
