// <feature:notifications>
import { websocket } from '@hono/bun';
// </feature>
import type { App, Server } from '@starter/server';

/** Serves the app with Bun.serve; `stop` waits for in-flight requests unless forced. */
export async function listen(app: App, port: number): Promise<Server> {
	const server = Bun.serve({
		port,
		fetch: (request: Request, self: unknown) => app.fetch(request, self as object),
		// <feature:notifications>
		websocket: { ...websocket, maxPayloadLength: 4096 },
		// </feature>
	});
	return { port: server.port!, stop: (force) => server.stop(force) };
}
