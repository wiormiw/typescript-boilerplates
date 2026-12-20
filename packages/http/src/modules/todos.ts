import type { TodosModule } from '@starter/core';
import { route } from '../routes.ts';

export const todosRoutes = (todos: TodosModule) => [
	route('post', '/api/todo-lists', todos.createList, { status: 201 }),
	route('get', '/api/todo-lists', todos.listLists),
	route('get', '/api/todo-lists/:listId', todos.getList),
	route('post', '/api/todo-lists/:listId/items', todos.addItem, { status: 201 }),
	route('post', '/api/todo-lists/:listId/items/:itemId/complete', todos.completeItem),
];
