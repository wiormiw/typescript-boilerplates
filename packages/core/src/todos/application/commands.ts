import { err, ok, type Result } from '@starter/lib/result';
import * as v from 'valibot';
import {
	conflict,
	notFound,
	type Conflict,
	type DomainError,
	type Invalid,
	type NotFound,
} from '../../kernel/errors.ts';
import type { IntegrationEvent, RequestContext, UnitOfWork } from '../../kernel/ports.ts';
import { id } from '../../kernel/schemas.ts';
import type { UseCase } from '../../kernel/use-case.ts';
import { parseTitle } from '../domain/title.ts';
import * as todos from '../domain/todo-list.ts';
import type { TodoTransaction } from './ports.ts';

const listId = id<todos.TodoListId>();
const itemId = id<todos.TodoItemId>();

export const CreateList = v.strictObject({ title: v.string() });
export const AddItem = v.strictObject({ listId, title: v.string() });
export const CompleteItem = v.strictObject({ listId, itemId });

export interface CommandDeps {
	readonly uow: UnitOfWork<TodoTransaction>;
	readonly newId: () => string;
	readonly now: () => Temporal.Instant;
}

export const createList =
	({
		uow,
		newId,
	}: CommandDeps): UseCase<v.InferOutput<typeof CreateList>, { id: todos.TodoListId }, Invalid> =>
	async (input, context) => {
		const title = parseTitle(input.title);
		if (!title.ok) return title;
		return uow.run(context, async ({ lists }) => {
			const list = todos.newTodoList(newId() as todos.TodoListId, context.userId, title.value);
			await lists.add(list);
			return ok({ id: list.id });
		});
	};

export const addItem =
	({
		uow,
		newId,
	}: CommandDeps): UseCase<
		v.InferOutput<typeof AddItem>,
		{ id: todos.TodoItemId },
		Invalid | NotFound | Conflict
	> =>
	async (input, context) => {
		const title = parseTitle(input.title);
		if (!title.ok) return title;
		const id = newId() as todos.TodoItemId;
		const result = await change(uow, context, input.listId, (list) =>
			todos.addItem(list, id, title.value),
		);
		return result.ok ? ok({ id }) : result;
	};

export const completeItem =
	({
		uow,
		now,
	}: CommandDeps): UseCase<v.InferOutput<typeof CompleteItem>, void, NotFound | Conflict> =>
	(input, context) =>
		change(uow, context, input.listId, (list) => todos.completeItem(list, input.itemId, now()));

/** Load, apply a rule, save, publish: the one path every change to a list takes. */
function change<E extends DomainError>(
	uow: UnitOfWork<TodoTransaction>,
	context: RequestContext,
	id: todos.TodoListId,
	rule: (list: todos.TodoList) => Result<todos.Change, E>,
): Promise<Result<void, E | NotFound | Conflict>> {
	return uow.run<void, E | NotFound | Conflict>(context, async ({ lists, publish }) => {
		const list = await lists.find(id);
		if (!list) return err(notFound('todo_list'));
		const changed = rule(list);
		if (!changed.ok) return changed;
		if (!(await lists.save(changed.value.list))) return err(conflict('todo_list.stale'));
		await publish(changed.value.events.map(toIntegrationEvent));
		return ok(undefined);
	});
}

/** A domain event is internal and free to change. What leaves the module is a versioned contract. */
const toIntegrationEvent = ({ listId, ownerId }: todos.TodoListEvent): IntegrationEvent => ({
	type: 'todos.list_completed.v1',
	payload: { listId, ownerId },
});
