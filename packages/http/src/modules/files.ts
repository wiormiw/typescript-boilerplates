import type { FilesModule, FlagsModule } from '@starter/core';
import type { Hono } from 'hono';
import { reply } from '../reply.ts';
import type { AppEnv } from '../types.ts';

/** Files are bytes, not JSON, so they are plain handlers instead of table rows. Mount after the middleware. */
export function fileRoutes(
	app: Hono<AppEnv>,
	files: FilesModule,
	gate: FlagsModule['gated'],
): void {
	const upload = gate('files', files.upload);
	const download = gate('files', files.download);
	app.post('/api/files', async (c) => {
		const input = {
			name: c.req.query('name') ?? '',
			contentType: c.req.header('content-type')?.split(';')[0] ?? '',
			bytes: new Uint8Array(await c.req.arrayBuffer()),
		};
		return reply(c, await upload(input, c.var.context), 201);
	});
	app.get('/api/files/:fileId', async (c) => {
		const result = await download(c.req.param(), c.var.context);
		if (!result.ok) return reply(c, result);
		const { bytes, contentType, name } = result.value;
		return c.body(bytes, 200, {
			'content-type': contentType,
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
		});
	});
}
