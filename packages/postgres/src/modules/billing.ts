import {
	usd,
	type BillingTransaction,
	type Invoice,
	type InvoiceReader,
	type Scope,
} from '@starter/core';
import { and, desc, eq } from 'drizzle-orm';
import { firstDelivery, inTenant, publisher, type Database, type Tx } from '../database.ts';
import { invoices } from '../schema/billing.ts';

const toInvoice = (row: typeof invoices.$inferSelect): Invoice => ({
	id: row.id,
	period: row.period,
	plan: row.plan,
	status: row.status,
	total: usd(row.totalCents),
});

export function billingTransaction(tx: Tx, scope: Scope): BillingTransaction {
	return {
		async ensureInvoice({ total, ...invoice }) {
			await tx
				.insert(invoices)
				.values({ ...invoice, tenantId: scope.tenantId, totalCents: total.cents })
				.onConflictDoNothing();
			const [row] = await tx
				.select()
				.from(invoices)
				.where(and(eq(invoices.period, invoice.period), eq(invoices.plan, invoice.plan)));
			return toInvoice(row!);
		},
		firstDelivery: (eventId) => firstDelivery(tx, 'payments', eventId, scope),
		async find(id) {
			const [row] = await tx.select().from(invoices).where(eq(invoices.id, id)).for('update');
			return row && toInvoice(row);
		},
		async markPaid(id) {
			await tx.update(invoices).set({ status: 'paid' }).where(eq(invoices.id, id));
		},
		publish: publisher(tx, scope),
	};
}

export function invoiceReader(db: Database): InvoiceReader {
	return (scope) =>
		inTenant(db, scope, async (tx) =>
			(await tx.select().from(invoices).orderBy(desc(invoices.period))).map(toInvoice),
		);
}
