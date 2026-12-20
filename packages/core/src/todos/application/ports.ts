import type { Publish, Scope } from '../../kernel/ports.ts';
import type { PageRequest } from '../../kernel/schemas.ts';
import type { TodoList, TodoListId } from '../domain/todo-list.ts';

/** What one transaction can do: the write side. */
export interface TodoTransaction {
	readonly lists: {
		find(id: TodoListId): Promise<TodoList | undefined>;
		add(list: TodoList): Promise<void>;
		/** False when someone else saved the list since it was loaded. */
		save(list: TodoList): Promise<boolean>;
	};
	readonly publish: Publish;
}

export interface TodoListSummary {
	readonly id: TodoListId;
	readonly title: string;
	readonly openItems: number;
}

/** The read side: exactly the shapes the queries return. */
export interface TodoListReader {
	get(id: TodoListId, scope: Scope): Promise<TodoList | undefined>;
	page(request: PageRequest, scope: Scope): Promise<TodoListSummary[]>;
}
