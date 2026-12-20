import type { Config, DatabaseResource, RuntimeParts } from '@starter/server';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sql';
import { isTransient } from './errors.ts';

/** A Bun.SQL pool, not yet connected: `start` checks it can reach the server. */
export function openPostgres(config: Config): RuntimeParts['openDatabase'] {
	return (url: string, name: string): DatabaseResource => {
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
			name,
			db,
			isTransient,
			start: ping,
			check: async () => (await ping(), { ok: true }),
			[Symbol.asyncDispose]: () => client.close(),
		};
	};
}
