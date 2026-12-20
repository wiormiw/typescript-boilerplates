import type { NotificationStore, UserId } from '@starter/core';
import { and, desc, eq, sql } from 'drizzle-orm';
import { firstDelivery, inTenant, type Database } from '../database.ts';
import { notifications } from '../schema/notifications.ts';

export function notificationStore(db: Database): NotificationStore {
	return {
		addOnce: (messageId, notification, scope) =>
			inTenant(db, scope, async (tx) => {
				if (!(await firstDelivery(tx, 'notifications', messageId, scope))) return false;
				await tx.insert(notifications).values({ ...notification, tenantId: scope.tenantId });
				return true;
			}),
		page: (userId, { page, pageSize }, scope) =>
			inTenant(db, scope, async (tx) => {
				const rows = await tx
					.select()
					.from(notifications)
					.where(eq(notifications.userId, userId))
					.orderBy(desc(notifications.createdAt))
					.limit(pageSize)
					.offset((page - 1) * pageSize);
				return rows.map((row) => ({
					id: row.id,
					userId: row.userId as UserId,
					type: row.type,
					data: row.data as Record<string, unknown>,
					read: row.readAt !== null,
				}));
			}),
		markRead: (userId, id, scope) =>
			inTenant(db, scope, async (tx) => {
				const rows = await tx
					.update(notifications)
					.set({ readAt: sql`coalesce(read_at, now())` })
					.where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
					.returning({ id: notifications.id });
				return rows.length > 0;
			}),
	};
}
