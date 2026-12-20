import { err, ok, type Result } from '@starter/lib/result';
import { invalid, notFound, type Invalid, type NotFound } from '../../kernel/errors.ts';
import type { Brand, UserId } from '../../kernel/types.ts';
import type { Title } from './title.ts';

export type TodoListId = Brand<string, 'TodoListId'>;
export type TodoItemId = Brand<string, 'TodoItemId'>;

export interface TodoItem {
	readonly id: TodoItemId;
	readonly title: Title;
	readonly completedAt: Temporal.Instant | null;
}

/** The aggregate is plain, read-only data. These functions are the only way to get a changed one. */
export interface TodoList {
	readonly id: TodoListId;
	readonly ownerId: UserId;
	readonly title: Title;
	readonly items: readonly TodoItem[];
	/** Optimistic concurrency: the version that was loaded. */
	readonly version: number;
}

export type TodoListEvent = {
	readonly type: 'completed';
	readonly listId: TodoListId;
	readonly ownerId: UserId;
};

export interface Change {
	readonly list: TodoList;
	readonly events: readonly TodoListEvent[];
}

export const MAX_ITEMS = 500;

export const newTodoList = (id: TodoListId, ownerId: UserId, title: Title): TodoList => ({
	id,
	ownerId,
	title,
	items: [],
	version: 0,
});

export function addItem(list: TodoList, id: TodoItemId, title: Title): Result<Change, Invalid> {
	if (list.items.length >= MAX_ITEMS) return err(invalid('title', 'The list is full.'));
	const items = [...list.items, { id, title, completedAt: null }];
	return ok({ list: { ...list, items }, events: [] });
}

export function completeItem(
	list: TodoList,
	itemId: TodoItemId,
	at: Temporal.Instant,
): Result<Change, NotFound> {
	const target = list.items.find((item) => item.id === itemId);
	if (!target) return err(notFound('todo_item'));
	if (target.completedAt) return ok({ list, events: [] });

	const items = list.items.map((item) => (item === target ? { ...item, completedAt: at } : item));
	const done = items.every((item) => item.completedAt);
	return ok({
		list: { ...list, items },
		events: done ? [{ type: 'completed', listId: list.id, ownerId: list.ownerId }] : [],
	});
}
