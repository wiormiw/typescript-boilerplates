import type {
	Scope,
	Title,
	TodoItemId,
	TodoList,
	TodoListId,
	TodoListReader,
	TodoTransaction,
	UserId,
} from '@starter/core';
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { inTenant, publisher, type Database, type Tx } from '../database.ts';
import { todoItems, todoLists } from '../schema/todos.ts';

// Rows were written through the domain, so restoring the brands here is safe.
async function load(tx: Tx, id: TodoListId): Promise<TodoList | undefined> {
	const [list] = await tx.select().from(todoLists).where(eq(todoLists.id, id));
	if (!list) return undefined;
	const items = await tx
		.select({ id: todoItems.id, title: todoItems.title, completedAt: todoItems.completedAt })
		.from(todoItems)
		.where(eq(todoItems.listId, id))
		.orderBy(asc(todoItems.position));
	return {
		id,
		ownerId: list.ownerId as UserId,
		title: list.title as Title,
		version: list.version,
		items: items.map((item) => ({
			...item,
			id: item.id as TodoItemId,
			title: item.title as Title,
		})),
	};
}

export function todoTransaction(tx: Tx, scope: Scope): TodoTransaction {
	return {
		lists: {
			find: (id) => load(tx, id),
			async add({ id, ownerId, title, version }) {
				await tx
					.insert(todoLists)
					.values({ id, tenantId: scope.tenantId, ownerId, title, version });
			},
			async save({ id, title, version, items }) {
				const updated = await tx
					.update(todoLists)
					.set({ title, version: version + 1 })
					.where(and(eq(todoLists.id, id), eq(todoLists.version, version)))
					.returning({ id: todoLists.id });
				if (updated.length === 0) return false;
				if (items.length > 0) {
					await tx
						.insert(todoItems)
						.values(
							items.map((item, position) => ({
								...item,
								tenantId: scope.tenantId,
								listId: id,
								position,
							})),
						)
						.onConflictDoUpdate({
							target: todoItems.id,
							set: { completedAt: sql`excluded.completed_at`, title: sql`excluded.title` },
							// Unchanged rows are skipped, so the audit trail records only real changes.
							setWhere: sql`${todoItems.completedAt} is distinct from excluded.completed_at or ${todoItems.title} <> excluded.title`,
						});
				}
				return true;
			},
		},
		publish: publisher(tx, scope),
	};
}

export function todoListReader(db: Database): TodoListReader {
	return {
		get: (id, scope) => inTenant(db, scope, (tx) => load(tx, id)),
		page: ({ page, pageSize }, scope) =>
			inTenant(db, scope, async (tx) => {
				const rows = await tx
					.select({ id: todoLists.id, title: todoLists.title, openItems: count(todoItems.id) })
					.from(todoLists)
					.leftJoin(
						todoItems,
						and(eq(todoItems.listId, todoLists.id), isNull(todoItems.completedAt)),
					)
					.groupBy(todoLists.id)
					.orderBy(desc(todoLists.createdAt), todoLists.id)
					.limit(pageSize)
					.offset((page - 1) * pageSize);
				return rows.map((row) => ({ ...row, id: row.id as TodoListId }));
			}),
	};
}
