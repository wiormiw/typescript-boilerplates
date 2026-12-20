import { expect, it } from 'vitest';
import { suite } from './harness.ts';

suite('files', ({ call, newTenant }) => {
	it('stores a file, checks what it really is, and keeps it private', async () => {
		const { token } = await newTenant();
		const upload = (type: string) =>
			call(token, 'POST', '/api/files?name=note.txt', 'hello', { 'content-type': type });
		expect((await upload('image/png')).status).toBe(400);
		const file = await upload('text/plain');
		expect(file.status).toBe(201);
		const download = await call(token, 'GET', `/api/files/${file.body.id}`);
		expect(download.body).toBe('hello');
		expect(download.headers.get('content-disposition')).toContain('attachment');
		expect(
			(await call((await newTenant()).token, 'GET', `/api/files/${file.body.id}`)).status,
		).toBe(404);
	});
});
