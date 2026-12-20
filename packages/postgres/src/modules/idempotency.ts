import type { IdempotencyStore } from '@starter/core';
import { and, eq, lt, sql } from 'drizzle-orm';
import { inTenant, type Database } from '../database.ts';
import { idempotencyKeys } from '../schema/platform.ts';

/** After this, a request that never finished is assumed to have crashed and may be retried. */
const LOCK_EXPIRY = sql`now() - interval '1 minute'`;

export function idempotencyStore(db: Database): IdempotencyStore {
	const match = (key: string) => eq(idempotencyKeys.key, key);
	return {
		begin: (scope, key, fingerprint) =>
			inTenant(db, scope, async (tx) => {
				const inserted = await tx
					.insert(idempotencyKeys)
					.values({ tenantId: scope.tenantId, key, fingerprint })
					.onConflictDoNothing()
					.returning({ key: idempotencyKeys.key });
				if (inserted.length > 0) return { state: 'new' };
				const [row] = await tx.select().from(idempotencyKeys).where(match(key));
				if (!row || row.fingerprint !== fingerprint) return { state: row ? 'mismatch' : 'busy' };
				if (row.status !== null) {
					return {
						state: 'done',
						response: {
							status: row.status,
							contentType: row.contentType ?? '',
							body: row.body ?? '',
						},
					};
				}
				const taken = await tx
					.update(idempotencyKeys)
					.set({ lockedAt: sql`now()` })
					.where(and(match(key), lt(idempotencyKeys.lockedAt, LOCK_EXPIRY)))
					.returning({ key: idempotencyKeys.key });
				return { state: taken.length > 0 ? 'new' : 'busy' };
			}),
		complete: (scope, key, response) =>
			inTenant(db, scope, async (tx) => {
				await tx.update(idempotencyKeys).set(response).where(match(key));
			}),
		release: (scope, key) =>
			inTenant(db, scope, async (tx) => {
				await tx.delete(idempotencyKeys).where(match(key));
			}),
	};
}
