import { integer, pgTable, text } from 'drizzle-orm/pg-core';
import { id, tenantId } from './columns.ts';

export const files = pgTable('files', {
	id: id(),
	tenantId: tenantId(),
	name: text('name').notNull(),
	contentType: text('content_type').notNull(),
	size: integer('size').notNull(),
});
