import type { NotificationsModule, Realtime } from '@starter/core';
import type { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { UpgradeWebSocket } from 'hono/ws';
import type { Authenticate } from '../auth.ts';
import { signedIn } from '../middleware/index.ts';
import { problem } from '../reply.ts';
import { route } from '../routes.ts';
import type { AppEnv } from '../types.ts';

const HEARTBEAT_MS = 5000;
/** Open streams per user on one pod: enough for a few tabs, not enough to exhaust the pod. */
const MAX_STREAMS_PER_USER = 5;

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
	/** How often an open stream checks its session is still valid, so signing out ends it. */
	readonly recheckMs?: number;
}

/** Counts a user's open streams on this pod; `open` answers false at the limit. */
function streamCounter() {
	const open = new Map<string, number>();
	return {
		open(userId: string) {
			const count = open.get(userId) ?? 0;
			if (count >= MAX_STREAMS_PER_USER) return false;
			open.set(userId, count + 1);
			return true;
		},
		close(userId: string) {
			const count = (open.get(userId) ?? 1) - 1;
			if (count > 0) open.set(userId, count);
			else open.delete(userId);
		},
	};
}

/** Live pushes over SSE and WebSocket. Mount before the deadline, which only fits short requests. */
export function liveStreams(app: Hono<AppEnv>, deps: LiveDeps): void {
	const streams = streamCounter();
	const recheckMs = deps.recheckMs ?? 60_000;

	app.get('/stream/notifications', signedIn(deps.authenticate), async (c) => {
		const { userId } = c.var.context;
		if (!streams.open(userId)) return problem(c, 429, 'rate_limited');
		const authorization = c.req.header('authorization');
		return streamSSE(c, async (stream) => {
			const closed = Promise.withResolvers<void>();
			const close = () => closed.resolve();
			const unsubscribe = deps.realtime.subscribe(
				userId,
				(data) => void stream.writeSSE({ event: 'notification', data }),
			);
			const heartbeat = setInterval(
				() => void stream.writeSSE({ event: 'ping', data: '' }),
				HEARTBEAT_MS,
			);
			const recheck = setInterval(
				async () => (await deps.authenticate(authorization)) ?? close(),
				recheckMs,
			);
			stream.onAbort(close);
			deps.closing.addEventListener('abort', close, { once: true });
			try {
				await stream.writeSSE({ event: 'ready', data: '' });
				await closed.promise;
			} finally {
				clearInterval(heartbeat);
				clearInterval(recheck);
				unsubscribe();
				deps.closing.removeEventListener('abort', close);
				streams.close(userId);
			}
		});
	});
	app.get(
		'/ws',
		deps.upgradeWebSocket(() => {
			// `state` moves one way: waiting for a token, checking it, live, closed. A socket that closes while
			// its token is being checked must not subscribe afterwards, or nothing would ever unsubscribe it.
			let state: 'waiting' | 'checking' | 'live' | 'closed' = 'waiting';
			let userId: string | undefined;
			let unsubscribe: (() => void) | undefined;
			let deadline: ReturnType<typeof setTimeout> | undefined;
			let recheck: ReturnType<typeof setInterval> | undefined;
			let shutdown: (() => void) | undefined;
			return {
				onOpen(_, ws) {
					// A browser cannot set headers on a WebSocket, and a token in the URL ends up in logs.
					deadline = setTimeout(() => ws.close(1008, 'no token'), 5000);
					shutdown = () => ws.close(1001, 'server shutting down');
					deps.closing.addEventListener('abort', shutdown, { once: true });
				},
				async onMessage(event, ws) {
					if (state !== 'waiting') return;
					state = 'checking';
					const authorization = `Bearer ${String(event.data)}`;
					const found = await deps.authenticate(authorization);
					if (state !== 'checking') return; // closed meanwhile
					if (!found) return ws.close(1008, 'bad token');
					if (!streams.open(found.userId)) return ws.close(1013, 'too many streams');
					state = 'live';
					userId = found.userId;
					clearTimeout(deadline);
					unsubscribe = deps.realtime.subscribe(found.userId, (data) => ws.send(data));
					recheck = setInterval(async () => {
						if (!(await deps.authenticate(authorization))) ws.close(1008, 'signed out');
					}, recheckMs);
					ws.send(JSON.stringify({ type: 'ready' }));
				},
				onClose() {
					state = 'closed';
					clearTimeout(deadline);
					clearInterval(recheck);
					unsubscribe?.();
					if (userId) streams.close(userId);
					if (shutdown) deps.closing.removeEventListener('abort', shutdown);
				},
			};
		}),
	);
}
