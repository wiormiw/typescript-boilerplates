import type { Flags, FlagStore } from '@starter/core';
import { inTenant, type Database } from '../database.ts';
import { flags } from '../schema/platform.ts';

export function flagStore(db: Database): FlagStore {
	return {
		overrides: (scope) =>
			inTenant(db, scope, async (tx) => {
				const rows = await tx.select().from(flags);
				return Object.fromEntries(rows.map((row) => [row.name, row.enabled])) as Partial<Flags>;
			}),
		set: (name, enabled, scope) =>
			inTenant(db, scope, async (tx) => {
				await tx
					.insert(flags)
					.values({ tenantId: scope.tenantId, name, enabled })
					.onConflictDoUpdate({ target: [flags.tenantId, flags.name], set: { enabled } });
			}),
	};
}
