import { expect, it } from 'vitest';
import { until } from '../support.ts';
import { suite } from './harness.ts';
import { completeAList } from './todo-helpers.ts';

suite('todos -> notifications', (api) => {
	const { call, newTenant, server } = api;

	it('delivers a completed list as a notification over SSE and WebSocket', async () => {
		const { token } = await newTenant();
		const abort = new AbortController();
		const stream = await fetch(`${server().url}/stream/notifications`, {
			headers: { authorization: `Bearer ${token}` },
			signal: abort.signal,
		});
		let sse = '';
		void (async () => {
			const decoder = new TextDecoder();
			for await (const chunk of stream.body!) sse += decoder.decode(chunk, { stream: true });
		})().catch(() => {});
		const socket = new WebSocket(`${server().url.replace('http', 'ws')}/ws`);
		const messages: string[] = [];
		socket.addEventListener('message', (event) => messages.push(String(event.data)));
		socket.addEventListener('open', () => socket.send(token));
		await until(() => messages.some((m) => m.includes('ready')) && sse.includes('ready'));

		const listId = await completeAList(api, token);

		await until(() => sse.includes(listId) && messages.some((m) => m.includes(listId)));
		const inbox = (await call(token, 'GET', '/api/notifications')).body;
		expect(inbox).toMatchObject([{ type: 'todos.list_completed.v1', read: false }]);
		expect((await call(token, 'POST', `/api/notifications/${inbox[0].id}/read`)).status).toBe(204);
		abort.abort();
		socket.close();
	}, 20_000);

	it('pushes to a client connected to one pod when the change happens on another', async () => {
		const { token } = await newTenant();
		const podB = api.callOn(await api.another());
		const abort = new AbortController();
		const stream = await fetch(`${server().url}/stream/notifications`, {
			headers: { authorization: `Bearer ${token}` },
			signal: abort.signal,
		});
		let sse = '';
		void (async () => {
			const decoder = new TextDecoder();
			for await (const chunk of stream.body!) sse += decoder.decode(chunk, { stream: true });
		})().catch(() => {});
		await until(() => sse.includes('ready'));

		const listId = await completeAList(api, token, podB);

		await until(() => sse.includes(listId));
		abort.abort();
	}, 20_000);
});
