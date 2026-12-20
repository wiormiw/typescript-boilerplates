import { hash, verify } from '@node-rs/argon2';
import { serve } from '@hono/node-server';
// <feature:notifications>
import { upgradeWebSocket } from '@hono/node-server';
import { WebSocketServer } from 'ws';
// </feature>
import { getConnInfo } from '@hono/node-server/conninfo';
import { run } from '@starter/server';
import { isTransient } from './errors.ts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { randomUUIDv7 } from 'node:crypto';
import pg from 'pg';
import { createClient } from 'redis';

await run(
	{
		newId: () => randomUUIDv7(),
		hasher: {
			hash: (password) => hash(password),
			verify: (hashed, password) => verify(hashed, password),
		},
		// <feature:notifications>
		upgradeWebSocket,
		// </feature>
		clientIp: (c) => getConnInfo(c).remote.address ?? 'unknown',
		database(url, config, logger) {
			const pool = new pg.Pool({
				connectionString: url,
				max: config.DB_POOL_MAX,
				statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
				lock_timeout: config.DB_LOCK_TIMEOUT_MS,
				connectionTimeoutMillis: config.STARTUP_TIMEOUT_MS,
			});
			// Without a listener, an idle connection dropped by the server crashes the process.
			pool.on('error', (err) => logger.error({ err }, 'idle database connection failed'));
			const db = drizzle(pool);
			const ping = async () => void (await db.execute(sql`select 1`));
			return {
				name: 'database',
				db,
				isTransient,
				start: ping,
				check: async () => (await ping(), { ok: true }),
				[Symbol.asyncDispose]: () => pool.end(),
			};
		},
		redis(url, logger) {
			// Without an offline queue, commands fail at once while disconnected, so the callers' fallbacks take over.
			const client = createClient({
				url,
				disableOfflineQueue: true,
				socket: { connectTimeout: 1000, reconnectStrategy: (tries) => Math.min(tries * 100, 3000) },
			});
			// A duplicate shares the settings, and resubscribes by itself after a reconnect.
			const subscriber = client.duplicate();
			for (const connection of [client, subscriber])
				connection.on('error', (err) => logger.warn({ err }, 'redis error'));
			return {
				name: 'redis',
				async start() {
					await client.connect();
					await subscriber.connect();
				},
				check: async () => ({ ok: (await client.ping()) === 'PONG' }),
				send: (command, args) =>
					client.sendCommand([command, ...args], { abortSignal: AbortSignal.timeout(1000) }),
				subscribe: (channel, listener) =>
					subscriber.subscribe(channel, (message) => listener(message)),
				async [Symbol.asyncDispose]() {
					client.destroy();
					subscriber.destroy();
				},
			};
		},
		listen: (app, port) =>
			new Promise((resolve) => {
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
			}),
	},
	process.env,
);
