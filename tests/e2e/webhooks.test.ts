import { expect, it } from 'vitest';
import { suite } from './harness.ts';

suite('webhooks', ({ call, newTenant }) => {
	it('hides a feature that the tenant switched off', async () => {
		const { token } = await newTenant();
		expect((await call(token, 'GET', '/api/webhooks')).status).toBe(200);
		expect((await call(token, 'PUT', '/api/flags/webhooks', { enabled: false })).status).toBe(204);
		expect((await call(token, 'GET', '/api/webhooks')).status).toBe(404);
	});
});
