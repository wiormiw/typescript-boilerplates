import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ORIGIN } from '../support.ts';
import { suite } from './harness.ts';

suite('platform', ({ call, newTenant, newMember, server }) => {
	it('repeats a POST safely with an Idempotency-Key', async () => {
		const { token } = await newTenant();
		const key = { 'idempotency-key': randomUUID() };
		const member = newMember();
		const first = await call(token, 'POST', '/api/members', member, key);
		const again = await call(token, 'POST', '/api/members', member, key);
		expect(again).toMatchObject({ status: 201, body: first.body });
		expect(again.headers.get('idempotency-replayed')).toBe('true');
		expect((await call(token, 'POST', '/api/members', newMember(), key)).status).toBe(409);
	});

	it('speaks the client’s language and reports field errors', async () => {
		const { token } = await newTenant();
		const response = await call(
			token,
			'POST',
			'/api/members',
			{ ...newMember(), email: 'x' },
			{ 'accept-language': 'id-ID,id;q=0.9' },
		);
		expect(response).toMatchObject({
			status: 400,
			body: {
				code: 'validation',
				title: 'Beberapa isian tidak valid.',
				errors: { email: expect.any(Array) },
			},
		});
	});

	it('documents its API, sends security headers and allows only listed origins', async () => {
		const api = (await call(undefined, 'GET', '/openapi.json')).body;
		expect(api.paths['/api/members'].post.requestBody).toBeDefined();
		expect(api.openapi).toBe('3.1.0');
		expect(api.paths['/api/members'].post.security).toEqual([{ bearer: [] }]);
		expect(api.paths['/auth/register'].post.security).toEqual([]);
		// <feature:todos>
		expect(api.paths['/api/todo-lists/{listId}/items'].post.parameters[0]).toMatchObject({
			name: 'listId',
			in: 'path',
		});
		// </feature>
		const docs = await call(undefined, 'GET', '/docs');
		expect(docs.status).toBe(200);
		expect(docs.headers.get('content-type')).toContain('text/html');
		const preflight = (from: string) =>
			call(undefined, 'OPTIONS', '/api/members', undefined, {
				origin: from,
				'access-control-request-method': 'POST',
			});
		expect((await preflight(ORIGIN)).headers.get('access-control-allow-origin')).toBe(ORIGIN);
		expect(
			(await preflight('https://evil.test')).headers.get('access-control-allow-origin'),
		).toBeNull();
		expect(
			(await call(undefined, 'GET', '/health/live')).headers.get('strict-transport-security'),
		).toContain('max-age');
		expect((await call(undefined, 'GET', '/health/ready')).status).toBe(200);
	});

	// Last on purpose: it stops the server.
	it('on SIGTERM turns unready first, then exits cleanly', async () => {
		const exited = new Promise<number | null>((resolve) => server().process.once('exit', resolve));
		server().process.kill('SIGTERM');
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect((await fetch(`${server().url}/health/ready`)).status).toBe(503);
		expect(await exited).toBe(0);
	}, 20_000);
});
