import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const url =
	process.env['DATABASE_MIGRATION_URL'] ?? 'postgres://postgres:owner@127.0.0.1:4732/starter';
const directory = new URL('../packages/postgres/migrations/', import.meta.url);

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
	await client.query('create table if not exists migrations (name text primary key)');
	// Two deploys at once wait here instead of applying the same file twice.
	await client.query('select pg_advisory_lock(4700)');
	const done = new Set((await client.query('select name from migrations')).rows.map((r) => r.name));
	for (const name of (await readdir(directory)).sort()) {
		if (done.has(name)) continue;
		await client.query('begin');
		await client.query(await readFile(new URL(name, directory), 'utf8'));
		await client.query('insert into migrations (name) values ($1)', [name]);
		await client.query('commit');
		console.log(`applied ${name}`);
	}
	// Passwords come from the environment, never from a file in git. The defaults are for local use.
	if (
		process.env['NODE_ENV'] === 'production' &&
		!(process.env['APP_DB_PASSWORD'] && process.env['WORKER_DB_PASSWORD'])
	) {
		throw new Error('APP_DB_PASSWORD and WORKER_DB_PASSWORD are required in production');
	}
	for (const [role, password] of [
		['app', process.env['APP_DB_PASSWORD'] ?? 'app'],
		['worker', process.env['WORKER_DB_PASSWORD'] ?? 'worker'],
	] as const) {
		await client.query(`alter role ${role} password ${client.escapeLiteral(password)}`);
	}
} finally {
	await client.end();
}
