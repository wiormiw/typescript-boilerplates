import { err, ok, type Result } from '@starter/lib/result';
import * as v from 'valibot';
import { conflict, notFound, type Conflict, type NotFound } from '../kernel/errors.ts';
import type { Instrumentation, Publish, Scope, UnitOfWork } from '../kernel/ports.ts';
import { Nothing } from '../kernel/schemas.ts';
import { operations, type UseCase } from '../kernel/use-case.ts';
import { format, usd, type Money } from './money.ts';

export const PLANS = {
	free: usd(0n),
	pro: usd(1900n),
	business: usd(9900n),
} as const satisfies Record<string, Money>;
export type Plan = keyof typeof PLANS;

export interface Invoice {
	readonly id: string;
	/** `YYYY-MM`. A tenant has at most one invoice per plan and period. */
	readonly period: string;
	readonly plan: Plan;
	readonly total: Money;
	readonly status: 'open' | 'paid';
}

export interface BillingTransaction {
	/** The invoice for this plan and period, created when there is none. */
	ensureInvoice(invoice: Invoice): Promise<Invoice>;
	/** True the first time the payment event is seen. */
	firstDelivery(eventId: string): Promise<boolean>;
	find(id: string): Promise<Invoice | undefined>;
	markPaid(id: string): Promise<void>;
	readonly publish: Publish;
}

/** The tenant's invoices, newest period first. */
export type InvoiceReader = (scope: Scope) => Promise<Invoice[]>;

export interface BillingDeps {
	readonly uow: UnitOfWork<BillingTransaction>;
	readonly invoices: InvoiceReader;
	readonly newId: () => string;
	readonly now: () => Temporal.Instant;
	readonly instrumentation: Instrumentation;
}

export type BillingModule = ReturnType<typeof createBillingModule>;

export const Subscribe = v.strictObject({ plan: v.picklist(['pro', 'business']) });
export const PaymentEvent = v.object({
	id: v.string(),
	tenantId: v.pipe(v.string(), v.uuid()),
	invoiceId: v.pipe(v.string(), v.uuid()),
});

type InvoiceView = Omit<Invoice, 'total'> & { total: string };
const view = (invoice: Invoice): InvoiceView => ({ ...invoice, total: format(invoice.total) });

export function createBillingModule({ uow, invoices, newId, now, instrumentation }: BillingDeps) {
	const { guarded } = operations('billing', instrumentation);

	const subscribe: UseCase<v.InferOutput<typeof Subscribe>, InvoiceView> = async (
		{ plan },
		context,
	) =>
		uow.run<InvoiceView, never>(context, async (tx) => {
			const invoice = {
				id: newId(),
				period: now().toString().slice(0, 7),
				plan,
				total: PLANS[plan],
				status: 'open' as const,
			};
			return ok(view(await tx.ensureInvoice(invoice)));
		});

	const list: UseCase<object, InvoiceView[]> = async (_, context) =>
		ok((await invoices(context)).map(view));

	return {
		subscribe: guarded('subscribe', 'billing:manage', Subscribe, subscribe),
		list: guarded('list', 'billing:manage', Nothing, list),
		/** Called for a payment provider's signed webhook, which may arrive more than once. */
		settle: (
			event: v.InferOutput<typeof PaymentEvent>,
			scope: Scope,
		): Promise<Result<void, NotFound | Conflict>> =>
			uow.run<void, NotFound | Conflict>(scope, async (tx) => {
				if (!(await tx.firstDelivery(event.id))) return ok(undefined);
				const invoice = await tx.find(event.invoiceId);
				if (!invoice) return err(notFound('invoice'));
				if (invoice.status !== 'open') return err(conflict('invoice.not_open'));
				await tx.markPaid(invoice.id);
				await tx.publish([
					{
						type: 'billing.invoice_paid.v1',
						payload: { invoiceId: invoice.id, plan: invoice.plan },
					},
				]);
				return ok(undefined);
			}),
	};
}
