// <feature:bun>
import { execFileSync } from 'node:child_process';
// </feature>
import {
	isTransientState,
	sqlstateIn,
	unitOfWork,
	type Database,
} from '../packages/postgres/src/index.ts';
// <feature:node>
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { isTransient as nodeIsTransient } from '../apps/node/src/errors.ts';
// </feature>
import { describe, expect, it } from 'vitest';
// <feature:node|bun>
import { APP_URL } from './support.ts';
// </feature>

const raise = (code: string) => `do $$ begin raise exception using errcode = '${code}'; end $$`;

describe('what Postgres says is safe to retry', () => {
	it.each([
		['40P01', true],
		['40001', true],
		['23505', false],
		[undefined, false],
	])('%s -> %s', (state, expected) => expect(isTransientState(state)).toBe(expected));

	it('finds the code on the error itself or on a cause, and stops looking', () => {
		expect(sqlstateIn({ code: 'a' }, 'code')).toBe('a');
		expect(sqlstateIn({ cause: { cause: { code: 'b' } } }, 'code')).toBe('b');
		expect(sqlstateIn({ errno: 'c' }, 'code')).toBeUndefined();
		const loop: { cause?: unknown } = {};
		loop.cause = loop;
		expect(sqlstateIn(loop, 'code')).toBeUndefined();
	});
});

// Each runtime says where its driver puts the code, checked here against a real server error.
// <feature:node>
describe('node-postgres errors', () => {
	it.each([
		['40P01', true],
		['40001', true],
		['23505', false],
	])('%s -> %s', async (code, expected) => {
		const pool = new pg.Pool({ connectionString: APP_URL });
		const error = await drizzle(pool)
			.execute(sql.raw(raise(code)))
			.then(
				() => undefined,
				(e: unknown) => e,
			);
		await pool.end();
		expect(nodeIsTransient(error)).toBe(expected);
	});
});
// </feature>

// <feature:bun>
describe('Bun.SQL errors', () => {
	it('recognises a deadlock and not a unique violation', () => {
		const script = `
			import { sql } from 'drizzle-orm';
			import { drizzle } from 'drizzle-orm/bun-sql';
			import { isTransient } from ${JSON.stringify(`${import.meta.dirname}/../apps/bun/src/errors.ts`)};
			const db = drizzle(new Bun.SQL(${JSON.stringify(APP_URL)}));
			const check = (q) => db.execute(sql.raw(q)).then(() => 'no error', (e) => isTransient(e));
			console.log(JSON.stringify([await check(${JSON.stringify(raise('40P01'))}), await check(${JSON.stringify(raise('23505'))})]));
			process.exit(0);`;
		const output = execFileSync(process.env['BUN'] ?? 'bun', ['-e', script], {
			cwd: 'apps/bun',
			encoding: 'utf8',
		});
		expect(JSON.parse(output)).toEqual([true, false]);
	});
});
// </feature>

describe('unit of work', () => {
	const failing = (code: string) => {
		let runs = 0;
		const db = {
			transaction: async () => {
				runs++;
				throw Object.assign(new Error('db'), { code });
			},
		} as unknown as Database;
		const retryable = (error: unknown) => isTransientState(sqlstateIn(error, 'code'));
		const scope = {} as Parameters<ReturnType<typeof unitOfWork>['run']>[0];
		return {
			run: () =>
				unitOfWork(db, retryable, () => null).run(scope, async () => ({ ok: true, value: 1 })),
			runs: () => runs,
		};
	};

	it.each([
		['40001', 3],
		['23505', 1],
	])('a transaction failing with %s runs %i time(s)', async (code, expected) => {
		const attempt = failing(code);
		await expect(attempt.run()).rejects.toThrow('db');
		expect(attempt.runs()).toBe(expected);
	});
});
