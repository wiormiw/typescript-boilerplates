import { getConnInfo } from '@hono/bun';
// <feature:notifications>
import { upgradeWebSocket, websocket } from '@hono/bun';
// </feature>
import { run } from '@starter/server';
import { isTransient } from './errors.ts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sql';

await run(
	{
		newId: () => Bun.randomUUIDv7(),
		// Argon2id is Bun's default.
		hasher: {
			hash: (password) => Bun.password.hash(password),
			verify: (hash, password) => Bun.password.verify(password, hash),
		},
		// <feature:notifications>
		upgradeWebSocket,
		// </feature>
		clientIp: (c) => getConnInfo(c).remote.address ?? 'unknown',
		database(url, config) {
			const client = new Bun.SQL({
				url,
				max: config.DB_POOL_MAX,
				connectionTimeout: Math.ceil(config.STARTUP_TIMEOUT_MS / 1000),
				connection: {
					statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
					lock_timeout: config.DB_LOCK_TIMEOUT_MS,
				},
			});
			const db = drizzle(client);
			const ping = async () => void (await db.execute(sql`select 1`));
			return {
				name: 'database',
				db,
				isTransient,
				start: ping,
				check: async () => (await ping(), { ok: true }),
				[Symbol.asyncDispose]: () => client.close(),
			};
		},
		redis(url) {
			const client = new Bun.RedisClient(url);
			const subscriber = new Bun.RedisClient(url);
			return {
				name: 'redis',
				async start() {
					await client.connect();
					await subscriber.connect();
				},
				check: async () => ({ ok: (await client.ping()) === 'PONG' }),
				send: (command, args) => client.send(command, args),
				subscribe: async (channel, listener) =>
					void (await subscriber.subscribe(channel, (message) => listener(message))),
				async [Symbol.asyncDispose]() {
					client.close();
					subscriber.close();
				},
			};
		},
		listen: async (app, port) => {
			const server = Bun.serve({
				port,
				fetch: (request: Request, self: unknown) => app.fetch(request, self as object),
				// <feature:notifications>
				websocket: { ...websocket, maxPayloadLength: 4096 },
				// </feature>
			});
			return { port: server.port!, stop: (force) => server.stop(force) };
		},
	},
	Bun.env,
);
