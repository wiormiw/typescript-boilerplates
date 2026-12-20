import { bigint, pgTable, text } from 'drizzle-orm/pg-core';
import { id, tenantId } from './columns.ts';

export const invoices = pgTable('invoices', {
	id: id(),
	tenantId: tenantId(),
	period: text('period').notNull(),
	plan: text('plan', { enum: ['free', 'pro', 'business'] }).notNull(),
	totalCents: bigint('total_cents', { mode: 'bigint' }).notNull(),
	status: text('status', { enum: ['open', 'paid'] }).notNull(),
});
