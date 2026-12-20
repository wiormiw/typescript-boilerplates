import type { JobQueue } from '@starter/core';
import { inTenant, type Database } from '../database.ts';
import { jobs } from '../schema/platform.ts';

export function jobQueue(db: Database): JobQueue {
	return {
		enqueue: (job, scope) =>
			inTenant(db, scope, async (tx) => {
				await tx.insert(jobs).values({ ...job, tenantId: scope.tenantId });
			}),
	};
}
