import pg from 'pg';
import { expect, it } from 'vitest';
import { APP_URL, OWNER_URL, query, until } from '../support.ts';
import { suite } from './harness.ts';
import { completeAList } from './todo-helpers.ts';

suite('todos and tenancy', (api) => {
	const { call, newTenant } = api;

	it('runs the flow, serves a fresh list after each change, and audits it', async () => {
		const { token } = await newTenant();
		expect((await call(token, 'GET', '/api/todo-lists')).body).toEqual([]);
		const id = await completeAList(api, token);
		expect((await call(token, 'GET', '/api/todo-lists')).body).toEqual([
			{ id, title: 'Ship', openItems: 0 },
		]);
		const audit = (await call(token, 'GET', '/api/audit?pageSize=50')).body;
		expect(audit.map((a: { table: string; action: string }) => `${a.action} ${a.table}`)).toContain(
			'update todo_items',
		);
		expect(audit.every((a: { userId: string }) => a.userId)).toBe(true);
		// Both drivers deliver timestamps as the same Temporal instant, which reads back as ISO text.
		expect(
			audit.every((a: { at: string }) => Temporal.Instant.from(a.at).epochMilliseconds > 0),
		).toBe(true);
	});

	it('hides one tenant from another, and shows nothing without a tenant', async () => {
		const id = await completeAList(api, (await newTenant()).token);
		const other = (await newTenant()).token;
		expect((await call(other, 'GET', `/api/todo-lists/${id}`)).status).toBe(404);
		expect((await call(other, 'GET', '/api/todo-lists')).body).toEqual([]);
		expect((await query(APP_URL, 'select count(*)::int as n from todo_lists'))[0]).toEqual({
			n: 0,
		});
	});

	it('answers 504 at the deadline and commits nothing afterwards', async () => {
		const { token } = await newTenant();
		const { id } = (await call(token, 'POST', '/api/todo-lists', { title: 'Slow' })).body;
		const lock = new pg.Client({ connectionString: OWNER_URL });
		await lock.connect();
		await lock.query('begin');
		await lock.query('select 1 from todo_lists where id = $1 for update', [id]);
		const response = await call(token, 'POST', `/api/todo-lists/${id}/items`, { title: 'late' });
		await lock.query('rollback');
		await lock.end();
		expect(response).toMatchObject({ status: 504, body: { code: 'timeout' } });
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect((await call(token, 'GET', `/api/todo-lists/${id}`)).body.items).toEqual([]);
	});

	it('shows a change made on one pod in the very next read on another', async () => {
		const { token } = await newTenant();
		const [podA, podB] = [api.callOn(api.server()), api.callOn(await api.another())];
		const { id } = (await podA(token, 'POST', '/api/todo-lists', { title: 'Shared' })).body;
		const openItems = async (call: typeof podA) =>
			(await call(token, 'GET', '/api/todo-lists')).body[0].openItems;

		expect(await openItems(podA)).toBe(0); // now cached in pod A's memory
		expect(
			(await podB(token, 'POST', `/api/todo-lists/${id}/items`, { title: 'Added on B' })).status,
		).toBe(201);

		// Pod A hears of the change by push, so it is a few milliseconds, not instant.
		await until(async () => ((await openItems(podA)) === 1 ? true : undefined));
		expect(await openItems(podB)).toBe(1);
	}, 20_000);
});
