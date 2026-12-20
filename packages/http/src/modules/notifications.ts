import type { NotificationsModule, Realtime } from '@starter/core';
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { UpgradeWebSocket } from 'hono/ws';
import type { Authenticate } from '../auth.ts';
import { signedIn } from '../middleware/index.ts';
import { route } from '../routes.ts';
import type { AppEnv } from '../types.ts';

const HEARTBEAT_MS = 5000;

export const notificationRoutes = (notifications: NotificationsModule) => [
	route('get', '/api/notifications', notifications.list),
	route('post', '/api/notifications/:notificationId/read', notifications.markRead),
];

export interface LiveDeps {
	readonly authenticate: Authenticate;
	readonly realtime: Realtime;
	/** Aborts when the process starts draining; long-lived streams close themselves on it. */
	readonly closing: AbortSignal;
	/** Only a runtime knows how to upgrade a socket. */
	readonly upgradeWebSocket: UpgradeWebSocket;
}

/** Live pushes over SSE and WebSocket. Mount before the deadline, which only fits short requests. */
export function liveStreams(app: Hono<AppEnv>, deps: LiveDeps): void {
	app.get('/stream/notifications', signedIn(deps.authenticate), (c) =>
		streamSSE(c, async (stream) => {
			const closed = Promise.withResolvers<void>();
			const unsubscribe = deps.realtime.subscribe(
				c.var.context.userId,
				(data) => void stream.writeSSE({ event: 'notification', data }),
			);
			const heartbeat = setInterval(
				() => void stream.writeSSE({ event: 'ping', data: '' }),
				HEARTBEAT_MS,
			);
			stream.onAbort(() => closed.resolve());
			const close = () => closed.resolve();
			deps.closing.addEventListener('abort', close, { once: true });
			await stream.writeSSE({ event: 'ready', data: '' });
			await closed.promise;
			clearInterval(heartbeat);
			unsubscribe();
			deps.closing.removeEventListener('abort', close);
		}),
	);
	app.get(
		'/ws',
		deps.upgradeWebSocket(() => {
			let unsubscribe: (() => void) | undefined;
			let deadline: NodeJS.Timeout | undefined;
			let close: (() => void) | undefined;
			return {
				onOpen(_, ws) {
					// A browser cannot set headers on a WebSocket, and a token in the URL ends up in logs.
					deadline = setTimeout(() => ws.close(1008, 'no token'), 5000);
					close = () => ws.close(1001, 'server shutting down');
					deps.closing.addEventListener('abort', close, { once: true });
				},
				async onMessage(event, ws) {
					if (unsubscribe) return;
					const found = await deps.authenticate(`Bearer ${String(event.data)}`);
					if (!found) return ws.close(1008, 'bad token');
					clearTimeout(deadline);
					unsubscribe = deps.realtime.subscribe(found.userId, (data) => ws.send(data));
					ws.send(JSON.stringify({ type: 'ready' }));
				},
				onClose() {
					clearTimeout(deadline);
					unsubscribe?.();
					if (close) deps.closing.removeEventListener('abort', close);
				},
			};
		}),
	);
}
