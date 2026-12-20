import type { IdentityStore, TenantId, User, UserId } from '@starter/core';
import { eq } from 'drizzle-orm';
import type { Database } from '../database.ts';
import { users } from '../schema/auth.ts';
import { tenants } from '../schema/platform.ts';

const toUser = (row: typeof users.$inferSelect): User => ({
	id: row.id as UserId,
	tenantId: row.tenantId as TenantId,
	email: row.email,
	role: row.role,
	twoFactorEnabled: row.twoFactorEnabled,
});

/** Accounts are looked up before a tenant is known, so this store is not tenant-scoped. */
export function identityStore(db: Database): IdentityStore {
	const one = async (where: ReturnType<typeof eq>) => {
		const [row] = await db.select().from(users).where(where);
		return row && toUser(row);
	};
	return {
		findByEmail: (email) => one(eq(users.email, email)),
		findById: (id) => one(eq(users.id, id)),
		async createTenant(id, name) {
			await db.insert(tenants).values({ id, name });
		},
		async removeTenant(id) {
			await db.delete(tenants).where(eq(tenants.id, id));
		},
	};
}
