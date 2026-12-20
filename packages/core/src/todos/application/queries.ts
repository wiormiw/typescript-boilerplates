import { err, ok } from '@starter/lib/result';
import * as v from 'valibot';
import { notFound, type NotFound } from '../../kernel/errors.ts';
import { id, type PageRequest } from '../../kernel/schemas.ts';
import type { UseCase } from '../../kernel/use-case.ts';
import type { TodoList, TodoListId } from '../domain/todo-list.ts';
import type { TodoListReader, TodoListSummary } from './ports.ts';

export const GetList = v.strictObject({ listId: id<TodoListId>() });

export const getList =
	(reader: TodoListReader): UseCase<v.InferOutput<typeof GetList>, TodoList, NotFound> =>
	async (input, context) => {
		const list = await reader.get(input.listId, context);
		return list ? ok(list) : err(notFound('todo_list'));
	};

export const listLists =
	(reader: TodoListReader): UseCase<PageRequest, TodoListSummary[]> =>
	async (request, context) =>
		ok(await reader.page(request, context));
