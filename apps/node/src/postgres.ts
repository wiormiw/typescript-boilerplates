import type { Config, DatabaseResource, Logger, RuntimeParts } from '@starter/server';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { isTransient } from './errors.ts';

/** A node-postgres pool, not yet connected: `start` checks it can reach the server. */
export function openPostgres(config: Config, logger: Logger): RuntimeParts['openDatabase'] {
	return (url: string, name: string): DatabaseResource => {
		const pool = new pg.Pool({
			connectionString: url,
			max: config.DB_POOL_MAX,
			statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
			lock_timeout: config.DB_LOCK_TIMEOUT_MS,
			connectionTimeoutMillis: config.STARTUP_TIMEOUT_MS,
		});
		// Without a listener, an idle connection dropped by the server crashes the process.
		pool.on('error', (err) =>
			logger.error({ err, database: name }, 'idle database connection failed'),
		);
		const db = drizzle(pool);
		const ping = async () => void (await db.execute(sql`select 1`));
		return {
			name,
			db,
			isTransient,
			start: ping,
			check: async () => (await ping(), { ok: true }),
			[Symbol.asyncDispose]: () => pool.end(),
		};
	};
}
