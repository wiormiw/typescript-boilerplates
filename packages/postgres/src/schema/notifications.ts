import { sql } from 'drizzle-orm';
import { pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { json, at, id, tenantId } from './columns.ts';

export const notifications = pgTable('notifications', {
	id: id(),
	tenantId: tenantId(),
	userId: uuid('user_id').notNull(),
	type: text('type').notNull(),
	data: json('data').notNull(),
	readAt: at('read_at'),
	createdAt: at('created_at')
		.notNull()
		.default(sql`now()`),
});
