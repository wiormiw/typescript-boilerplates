import { sql } from 'drizzle-orm';
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { at, id, tenantId } from './columns.ts';

export const todoLists = pgTable('todo_lists', {
	id: id(),
	tenantId: tenantId(),
	ownerId: uuid('owner_id').notNull(),
	title: text('title').notNull(),
	version: integer('version').notNull(),
	createdAt: at('created_at')
		.notNull()
		.default(sql`now()`),
});

export const todoItems = pgTable('todo_items', {
	id: id(),
	tenantId: tenantId(),
	listId: uuid('list_id').notNull(),
	position: integer('position').notNull(),
	title: text('title').notNull(),
	completedAt: at('completed_at'),
});
