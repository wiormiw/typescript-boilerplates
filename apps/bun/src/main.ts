import { getConnInfo } from '@hono/bun';
// <feature:notifications>
import { upgradeWebSocket } from '@hono/bun';
// </feature>
import { run, type RuntimeModule, type RuntimeParts } from '@starter/server';
import { openPostgres } from './postgres.ts';
import { openRedis } from './redis.ts';
import { listen } from './serve.ts';

/** What Bun brings to the shared container. Everything else is the same on every runtime. */
const bun: RuntimeModule = (c) =>
	c
		.registerValue('newId', () => Bun.randomUUIDv7())
		// Argon2id is Bun's default.
		.registerValue('hasher', {
			hash: (password: string) => Bun.password.hash(password),
			verify: (hash: string, password: string) => Bun.password.verify(password, hash),
		})
		// <feature:notifications>
		.registerValue('upgradeWebSocket', upgradeWebSocket)
		// </feature>
		.registerValue(
			'clientIp',
			((c) => getConnInfo(c).remote.address ?? 'unknown') satisfies RuntimeParts['clientIp'],
		)
		.registerFactory('openDatabase', (c) => openPostgres(c.get('config')), ['config'])
		.registerFactory('openRedis', () => openRedis(), [])
		.registerValue('listen', listen);

await run(bun, Bun.env);
