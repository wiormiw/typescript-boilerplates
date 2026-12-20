import type { Cache, Instrumentation } from '../kernel/ports.ts';
import { Page } from '../kernel/schemas.ts';
import { operations } from '../kernel/use-case.ts';
import { cachedReader, invalidating } from './application/caching.ts';
import * as commands from './application/commands.ts';
import type { TodoListReader } from './application/ports.ts';
import * as queries from './application/queries.ts';

export interface TodosDeps extends commands.CommandDeps {
	readonly reader: TodoListReader;
	readonly cache: Cache;
	readonly instrumentation: Instrumentation;
}

export type TodosModule = ReturnType<typeof createTodosModule>;

/**
 * The module's public face, and the one place that says which layers wrap which use case:
 * reads go through the cache (`cachedReader`), writes invalidate it (`invalidating`), and every use case
 * runs observed → authorized → validated (`guarded`). The walk-through is docs/follow-a-request.md.
 */
export function createTodosModule(deps: TodosDeps) {
	const { guarded } = operations('todos', deps.instrumentation);
	const write = { ...deps, uow: invalidating(deps.uow, deps.cache) };
	const reader = cachedReader(deps.reader, deps.cache);

	return {
		createList: guarded(
			'createList',
			'todos:write',
			commands.CreateList,
			commands.createList(write),
		),
		addItem: guarded('addItem', 'todos:write', commands.AddItem, commands.addItem(write)),
		completeItem: guarded(
			'completeItem',
			'todos:write',
			commands.CompleteItem,
			commands.completeItem(write),
		),
		getList: guarded('getList', 'todos:read', queries.GetList, queries.getList(reader)),
		listLists: guarded('listLists', 'todos:read', Page, queries.listLists(reader)),
	};
}
