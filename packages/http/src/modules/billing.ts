import { PaymentEvent, type BillingModule, type FlagsModule, type TenantId } from '@starter/core';
import type { Hono } from 'hono';
import * as v from 'valibot';
import { problem, reply } from '../reply.ts';
import { route } from '../routes.ts';
import type { AppEnv } from '../types.ts';

export const billingRoutes = (billing: BillingModule, gate: FlagsModule['gated']) => [
	route('post', '/api/billing/subscriptions', gate('billing', billing.subscribe), { status: 201 }),
	route('get', '/api/billing/invoices', gate('billing', billing.list)),
];

/** Authenticated by the provider's signature over the raw body, not by a user's token. */
export function paymentHook(
	app: Hono<AppEnv>,
	billing: BillingModule,
	/** True when the payment provider signed this body. */
	verify: (body: string, signature: string | undefined) => boolean,
): void {
	app.post('/hooks/payments', async (c) => {
		const raw = await c.req.text();
		if (!verify(raw, c.req.header('webhook-signature')))
			return problem(c, 401, 'unauthorized', 'bad_signature');
		const event = v.safeParse(v.pipe(v.string(), v.parseJson(), PaymentEvent), raw);
		if (!event.success) return problem(c, 400, 'validation');
		const scope = { tenantId: event.output.tenantId as TenantId, signal: c.var.signal };
		return reply(c, await billing.settle(event.output, scope));
	});
}
