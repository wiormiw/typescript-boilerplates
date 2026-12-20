import { expect } from 'vitest';
import type { Api } from './harness.ts';

/** Makes a list with one item and completes it, which publishes `todos.list_completed.v1`. */
export async function completeAList(
	{ call: defaultCall }: Pick<Api, 'call'>,
	token: string,
	call: Api['call'] = defaultCall,
): Promise<string> {
	const list = (await call(token, 'POST', '/api/todo-lists', { title: 'Ship' })).body;
	const item = (await call(token, 'POST', `/api/todo-lists/${list.id}/items`, { title: 'Test' }))
		.body;
	expect(
		(await call(token, 'POST', `/api/todo-lists/${list.id}/items/${item.id}/complete`)).status,
	).toBe(204);
	return list.id as string;
}
