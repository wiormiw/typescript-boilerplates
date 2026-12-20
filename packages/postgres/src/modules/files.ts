import type { FileStore } from '@starter/core';
import { eq } from 'drizzle-orm';
import { inTenant, type Database } from '../database.ts';
import { files } from '../schema/files.ts';

export function fileStore(db: Database): FileStore {
	return {
		add: (file, scope) =>
			inTenant(db, scope, async (tx) => {
				await tx.insert(files).values({ ...file, tenantId: scope.tenantId });
			}),
		find: (id, scope) =>
			inTenant(db, scope, async (tx) => {
				const [row] = await tx.select().from(files).where(eq(files.id, id));
				return row && { id: row.id, name: row.name, contentType: row.contentType, size: row.size };
			}),
	};
}
