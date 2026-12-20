import type { Cache, UnitOfWork } from '../../kernel/ports.ts';
import type { TodoListReader, TodoTransaction } from './ports.ts';

const namespace = (tenantId: string) => `todos:${tenantId}`;

/** Decorator: the list page comes from the cache. */
export const cachedReader = (reader: TodoListReader, cache: Cache): TodoListReader => ({
	get: reader.get,
	page: (request, scope) =>
		cache.get(namespace(scope.tenantId), `${request.page}:${request.pageSize}`, () =>
			reader.page(request, scope),
		),
});

/** Decorator: a committed change makes this tenant's cached pages stale. */
export const invalidating = (
	uow: UnitOfWork<TodoTransaction>,
	cache: Cache,
): UnitOfWork<TodoTransaction> => ({
	async run(scope, work) {
		const result = await uow.run(scope, work);
		if (result.ok) await cache.invalidate(namespace(scope.tenantId));
		return result;
	},
});
