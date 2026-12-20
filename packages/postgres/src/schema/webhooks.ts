import { pgTable, text } from 'drizzle-orm/pg-core';
import { json, id, tenantId } from './columns.ts';

export const webhookEndpoints = pgTable('webhook_endpoints', {
	id: id(),
	tenantId: tenantId(),
	url: text('url').notNull(),
	secret: text('secret').notNull(),
	eventTypes: json('event_types').notNull(),
});
