// The worker's side: the only code that reads across tenants, over its own database role.
import type { Job, Message, Scope, TenantId } from '@starter/core';
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import type { Database } from './database.ts';
import { session, verification } from './schema/auth.ts';
import { idempotencyKeys, inbox, jobs, outbox } from './schema/platform.ts';

export const MAX_ATTEMPTS = 8;
const LEASE = sql`now() + interval '1 minute'`;

export interface ClaimedJob extends Job, Scope {
	readonly id: string;
	readonly attempts: number;
}

/** The worker's side of the outbox and the job table. */
export interface WorkQueue {
	/** Publishes up to `batch` waiting events, in order, and marks them sent. Answers how many. */
	relay(publish: (message: Message) => Promise<void>, batch?: number): Promise<number>;
	/** Leases up to `batch` due jobs. */
	claim(batch?: number): Promise<ClaimedJob[]>;
	done(id: string): Promise<void>;
	failed(job: ClaimedJob, error: unknown): Promise<void>;
	purge(): Promise<void>;
}

export function workQueue(db: Database): WorkQueue {
	return {
		/**
		 * Publishes waiting events and marks them sent. A crash between the two sends one again, which
		 * is why consumers keep an inbox. `skip locked` lets several instances relay at once.
		 */
		relay: (publish: (message: Message) => Promise<void>, batch = 50) =>
			db.transaction(async (tx) => {
				const rows = await tx
					.select()
					.from(outbox)
					.where(isNull(outbox.processedAt))
					.orderBy(asc(outbox.id))
					.limit(batch)
					.for('update', { skipLocked: true });
				// In order, one at a time: a consumer may rely on the order events were written in.
				for (const row of rows) {
					await publish({
						id: row.id,
						tenantId: row.tenantId as TenantId,
						type: row.type,
						payload: row.payload as Record<string, unknown>,
						traceparent: row.traceparent ?? undefined,
					});
				}
				// One statement for the batch instead of one per event. A failed publish above sends the whole
				// batch again, which the consumers' inbox absorbs.
				if (rows.length > 0)
					await tx
						.update(outbox)
						.set({ processedAt: sql`now()` })
						.where(
							inArray(
								outbox.id,
								rows.map((row) => row.id),
							),
						);
				return rows.length;
			}),
		/** Leases due jobs by moving `run_at` forward, so a crashed worker's jobs come back by themselves. */
		claim: (batch = 10): Promise<ClaimedJob[]> =>
			db.transaction(async (tx) => {
				const due = await tx
					.select({ id: jobs.id })
					.from(jobs)
					.where(and(isNull(jobs.failedAt), lte(jobs.runAt, sql`now()`)))
					.orderBy(asc(jobs.runAt))
					.limit(batch)
					.for('update', { skipLocked: true });
				if (due.length === 0) return [];
				const rows = await tx
					.update(jobs)
					.set({ runAt: LEASE, attempts: sql`${jobs.attempts} + 1` })
					.where(
						inArray(
							jobs.id,
							due.map((row) => row.id),
						),
					)
					.returning();
				return rows.map((row) => ({
					id: row.id,
					tenantId: row.tenantId as TenantId,
					type: row.type,
					payload: row.payload as Record<string, unknown>,
					attempts: row.attempts,
				}));
			}),
		async done(id: string) {
			await db.delete(jobs).where(eq(jobs.id, id));
		},
		/** Retries with exponential backoff; after the last attempt the job is kept for a human. */
		async failed({ id, attempts }: ClaimedJob, error: unknown) {
			const lastError = error instanceof Error ? error.message : String(error);
			await db
				.update(jobs)
				.set(
					attempts >= MAX_ATTEMPTS
						? { failedAt: sql`now()`, lastError }
						: { runAt: sql`now() + make_interval(secs => ${2 ** attempts})`, lastError },
				)
				.where(eq(jobs.id, id));
		},
		/** The scheduled clean-up. Safe to run on every instance. */
		async purge() {
			const old = sql`now() - interval '7 days'`;
			await db
				.delete(outbox)
				.where(and(isNotNull(outbox.processedAt), lt(outbox.processedAt, old)));
			await db.delete(inbox).where(lt(inbox.receivedAt, old));
			await db
				.delete(idempotencyKeys)
				.where(lt(idempotencyKeys.lockedAt, sql`now() - interval '1 day'`));
			// A failed job keeps its payload, which can hold a reset link or a code; keep it a week for debugging.
			await db.delete(jobs).where(lt(jobs.failedAt, sql`now() - interval '7 days'`));
			await db.delete(session).where(lt(session.expiresAt, sql`now()`));
			await db.delete(verification).where(lt(verification.expiresAt, sql`now()`));
		},
	};
}
