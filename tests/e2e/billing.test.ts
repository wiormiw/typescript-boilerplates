import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { sign } from '../../packages/system/src/crypto.ts';
import { PAYMENT_SECRET } from '../support.ts';
import { suite } from './harness.ts';

suite('billing', ({ call, newTenant }) => {
	it('takes a payment once, however often the provider sends it', async () => {
		const { token, tenantId } = await newTenant();
		const invoice = (await call(token, 'POST', '/api/billing/subscriptions', { plan: 'pro' })).body;
		expect(invoice).toMatchObject({ total: 'USD 19.00', status: 'open' });
		expect((await call(token, 'POST', '/api/billing/subscriptions', { plan: 'pro' })).body.id).toBe(
			invoice.id,
		);
		const event = JSON.stringify({ id: randomUUID(), tenantId, invoiceId: invoice.id });
		const send = (secret: string) =>
			call(undefined, 'POST', '/hooks/payments', event, {
				'webhook-signature': sign(secret, event),
			});
		expect((await send('not the secret')).status).toBe(401);
		expect((await send(PAYMENT_SECRET)).status).toBe(204);
		expect((await send(PAYMENT_SECRET)).status).toBe(204);
		expect((await call(token, 'GET', '/api/billing/invoices')).body).toMatchObject([
			{ status: 'paid' },
		]);
	});
});
