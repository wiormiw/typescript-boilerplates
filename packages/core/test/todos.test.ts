import { describe, expect, it } from 'vitest';
import {
	createTodosModule,
	type IntegrationEvent,
	type RequestContext,
	type TodoList,
	type TodoTransaction,
	type UnitOfWork,
} from '../src/index.ts';

// No database, no HTTP, no framework: the use cases run against fakes of their ports.
function setup(options: { stale?: boolean } = {}) {
	const stored = new Map<string, TodoList>();
	const published: IntegrationEvent[] = [];
	const uow: UnitOfWork<TodoTransaction> = {
		run: (_scope, work) =>
			work({
				lists: {
					find: async (id) => stored.get(id),
					add: async (list) => void stored.set(list.id, list),
					save: async (list) => !options.stale && !!stored.set(list.id, list),
				},
				publish: async (events) => void published.push(...events),
			}),
	};
	const todos = createTodosModule({
		uow,
		reader: { get: async (id) => stored.get(id), page: async () => [] },
		cache: { get: (_namespace, _key, load) => load(), invalidate: async () => {} },
		newId: () => crypto.randomUUID(),
		now: () => Temporal.Instant.fromEpochMilliseconds(0),
		instrumentation: { logger: { info() {}, warn() {}, error() {} }, span: (_, work) => work() },
	});
	return { todos, published };
}

const context = {
	tenantId: crypto.randomUUID(),
	userId: crypto.randomUUID(),
	role: 'member',
} as unknown as RequestContext;

async function listWithItem(todos: ReturnType<typeof setup>['todos']) {
	const list = await todos.createList({ title: 'Ship' }, context);
	if (!list.ok) throw new Error('setup');
	const item = await todos.addItem({ listId: list.value.id, title: 'Test' }, context);
	if (!item.ok) throw new Error('setup');
	return { listId: list.value.id, itemId: item.value.id };
}

describe('todos', () => {
	it.each(['   ', 'x'.repeat(201)])('refuses a bad title', async (title) => {
		const result = await setup().todos.createList({ title }, context);
		expect(result).toMatchObject({
			error: { kind: 'invalid', fields: { title: expect.any(Array) } },
		});
	});

	it('refuses an unknown property before the handler runs', async () => {
		const result = await setup().todos.createList({ title: 'a', ownerId: 'x' }, context);
		expect(result).toMatchObject({ error: { kind: 'invalid' } });
	});

	it('publishes one integration event when the last item is done, and not again', async () => {
		const { todos, published } = setup();
		const ids = await listWithItem(todos);
		await todos.completeItem(ids, context);
		await todos.completeItem(ids, context);
		expect(published).toEqual([
			{ type: 'todos.list_completed.v1', payload: { listId: ids.listId, ownerId: context.userId } },
		]);
	});

	it('reports a lost update as a conflict and publishes nothing', async () => {
		const options = { stale: false };
		const { todos, published } = setup(options);
		const ids = await listWithItem(todos);
		options.stale = true;
		expect(await todos.completeItem(ids, context)).toMatchObject({ error: { kind: 'conflict' } });
		expect(published).toEqual([]);
	});
});
