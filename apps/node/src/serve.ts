import { serve } from '@hono/node-server';
import type { App, Server } from '@starter/server';
// <feature:notifications>
import { WebSocketServer } from 'ws';
// </feature>

/** Serves the app with @hono/node-server; `stop` waits for in-flight requests unless forced. */
export function listen(app: App, port: number): Promise<Server> {
	return new Promise((resolve) => {
		let websocket: object = {};
		// <feature:notifications>
		// The cast only bridges two typings of the same `ws` server under `exactOptionalPropertyTypes`.
		websocket = {
			websocket: { server: new WebSocketServer({ noServer: true, maxPayload: 4096 }) as never },
		};
		// </feature>
		const server = serve({ fetch: app.fetch, port, ...websocket }, (info) =>
			resolve({
				port: info.port,
				stop: (force) =>
					new Promise((done) => {
						if (force && 'closeAllConnections' in server) server.closeAllConnections();
						server.close(() => done());
					}),
			}),
		);
	});
}
