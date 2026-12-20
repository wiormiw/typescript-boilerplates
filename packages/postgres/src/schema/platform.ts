import { sql } from 'drizzle-orm';
import { boolean, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { json, at, id, tenantId } from './columns.ts';

export const tenants = pgTable('tenants', { id: id(), name: text('name').notNull() });

export const outbox = pgTable('outbox', {
	id: uuid('id').primaryKey().defaultRandom(),
	tenantId: tenantId(),
	type: text('type').notNull(),
	payload: json('payload').notNull(),
	traceparent: text('traceparent'),
	occurredAt: at('occurred_at')
		.notNull()
		.default(sql`now()`),
	processedAt: at('processed_at'),
});

export const inbox = pgTable('inbox', {
	consumer: text('consumer').notNull(),
	messageId: text('message_id').notNull(),
	tenantId: tenantId(),
	receivedAt: at('received_at')
		.notNull()
		.default(sql`now()`),
});

export const jobs = pgTable('jobs', {
	id: uuid('id').primaryKey().defaultRandom(),
	tenantId: tenantId(),
	type: text('type').notNull(),
	payload: json('payload').notNull(),
	attempts: integer('attempts').notNull().default(0),
	runAt: at('run_at')
		.notNull()
		.default(sql`now()`),
	failedAt: at('failed_at'),
	lastError: text('last_error'),
});

export const flags = pgTable('flags', {
	tenantId: tenantId(),
	name: text('name').notNull(),
	enabled: boolean('enabled').notNull(),
});

export const idempotencyKeys = pgTable('idempotency_keys', {
	tenantId: tenantId(),
	key: text('key').notNull(),
	fingerprint: text('fingerprint').notNull(),
	status: integer('status'),
	contentType: text('content_type'),
	body: text('body'),
	lockedAt: at('locked_at')
		.notNull()
		.default(sql`now()`),
});

export const auditLog = pgTable('audit_log', {
	id: id(),
	tenantId: tenantId(),
	userId: uuid('user_id'),
	table: text('table_name').notNull(),
	rowId: text('row_id'),
	action: text('action').notNull(),
	at: at('at')
		.notNull()
		.default(sql`now()`),
});
