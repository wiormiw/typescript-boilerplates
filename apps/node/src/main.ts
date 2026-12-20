import { hash, verify } from '@node-rs/argon2';
// <feature:notifications>
import { upgradeWebSocket } from '@hono/node-server';
// </feature>
import { getConnInfo } from '@hono/node-server/conninfo';
import { run, type RuntimeModule, type RuntimeParts } from '@starter/server';
import { randomUUIDv7 } from 'node:crypto';
import { openPostgres } from './postgres.ts';
import { openRedis } from './redis.ts';
import { listen } from './serve.ts';

/** What Node brings to the shared container. Everything else is the same on every runtime. */
const node: RuntimeModule = (c) =>
	c
		.registerValue('newId', () => randomUUIDv7())
		.registerValue('hasher', {
			hash: (password: string) => hash(password),
			verify: (hashed: string, password: string) => verify(hashed, password),
		})
		// <feature:notifications>
		.registerValue('upgradeWebSocket', upgradeWebSocket)
		// </feature>
		.registerValue(
			'clientIp',
			((c) => getConnInfo(c).remote.address ?? 'unknown') satisfies RuntimeParts['clientIp'],
		)
		.registerFactory('openDatabase', (c) => openPostgres(c.get('config'), c.get('logger')), [
			'config',
			'logger',
		])
		.registerFactory('openRedis', (c) => openRedis(c.get('logger')), ['logger'])
		.registerValue('listen', listen);

await run(node, process.env);
