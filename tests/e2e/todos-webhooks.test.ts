import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import { receiver, until } from '../support.ts';
import { suite } from './harness.ts';
import { completeAList } from './todo-helpers.ts';

suite('todos -> webhooks', (api) => {
	const { call, newTenant } = api;

	it('delivers a completed list as a signed webhook', async () => {
		const { token } = await newTenant();
		const hook = await receiver();
		const endpoint = await call(token, 'POST', '/api/webhooks', {
			url: hook.url,
			eventTypes: ['todos.list_completed.v1'],
		});
		expect(endpoint.status).toBe(201);
		const listId = await completeAList(api, token);
		const [delivery] = await until(() => (hook.received.length > 0 ? hook.received : undefined));
		const [, at, mac] = /^t=(\d+),v1=(\w+)$/.exec(String(delivery!.headers['webhook-signature']))!;
		expect(mac).toBe(
			createHmac('sha256', endpoint.body.secret).update(`${at}.${delivery!.body}`).digest('hex'),
		);
		expect(JSON.parse(delivery!.body)).toMatchObject({
			type: 'todos.list_completed.v1',
			data: { listId },
		});
		hook.close();
	}, 20_000);
});
