import type { AuditEntry, PageRequest, Scope } from '@starter/core';
import { desc } from 'drizzle-orm';
import { inTenant, type Database } from '../database.ts';
import { auditLog } from '../schema/platform.ts';

export const auditReader =
	(db: Database) =>
	({ page, pageSize }: PageRequest, scope: Scope) =>
		inTenant(db, scope, async (tx): Promise<AuditEntry[]> => {
			const rows = await tx
				.select()
				.from(auditLog)
				.orderBy(desc(auditLog.id))
				.limit(pageSize)
				.offset((page - 1) * pageSize);
			return rows.map(({ table, rowId, action, userId, at }) => ({
				table,
				rowId,
				action,
				userId,
				at,
			}));
		});
