import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, test } from 'vitest';
import {
	all,
	andThen,
	err,
	type ErrorOf,
	exec,
	fn,
	forget,
	isErr,
	isError,
	isOk,
	mapErr,
	mapOk,
	ok,
	orElse,
	pipe,
	type Result,
	unwrap,
	value,
	type ValueOf,
} from '@starter/lib/result';
import {
	assertTrue,
	captureLogger,
	type Equal,
	expectErr,
	expectOk,
	expectType,
} from '@starter/lib/testing';

// Distinct fields, so the errors are not structurally interchangeable.
class Missing extends Error {
	readonly tag = 'missing';
}
class Taken extends Error {
	readonly tag = 'taken';
}
class Gone extends Error {
	readonly tag = 'gone';
}

const lookup = (n: number): Result<number, Missing | Taken> =>
	n === 0 ? err(new Missing()) : n === 1 ? err(new Taken()) : ok(n);

class Forbidden extends Error {}

describe('result', () => {
	test('mapOk transforms a success', () => {
		expect(expectOk(mapOk(ok(2), (n) => n * 3))).toBe(6);
	});

	test('mapOk passes a failure through untouched', () => {
		const failure = err(new Forbidden('Denied.'));
		const mapped = mapOk(failure, () => 1);
		expect(mapped).toBe(failure);
		expect(expectErr(mapped)).toBeInstanceOf(Forbidden);
	});

	test('mapErr transforms a failure and passes a success through', () => {
		const mapped = mapErr(lookup(0), () => new Gone());
		expect(!mapped.ok && mapped.error).toBeInstanceOf(Gone);
		assertTrue<Equal<typeof mapped, Result<number, Gone>>>();
		const kept = lookup(5);
		expect<unknown>(mapErr(kept, () => new Gone())).toBe(kept);
	});

	test('andThen runs the next step on a success and skips it on a failure', async () => {
		const next = async (n: number): Promise<Result<string, Gone>> => ok(String(n));
		const chained = await andThen(lookup(7), next);
		expect(chained).toEqual(ok('7'));
		const failed = lookup(0);
		expect<unknown>(await andThen(failed, next)).toBe(failed);
		assertTrue<Equal<ErrorOf<typeof chained>, Missing | Taken | Gone>>();
	});

	test('isOk and isErr tell the branches apart', () => {
		expect(isOk(lookup(5))).toBe(true);
		expect(isErr(lookup(5))).toBe(false);
		expect(isErr(lookup(0))).toBe(true);
	});

	test('isError narrows to the one error, leaving the rest', () => {
		const missing = lookup(0);
		expect(isError(missing, Missing)).toBe(true);
		expect(isError(missing, Taken)).toBe(false);
		expect(isError(lookup(5), Missing)).toBe(false);

		const r = lookup(1);
		if (isError(r, Taken)) {
			expectType<Taken>(r.error);
			// @ts-expect-error the branch holds only Taken, not Missing
			expectType<Missing>(r.error);
		} else {
			throw new Error('expected Taken');
		}

		// The false branch keeps every other error, each still its own branch.
		const rest = lookup(0);
		if (isError(rest, Taken)) {
			throw new Error('expected Missing');
		} else {
			assertTrue<Equal<typeof rest, Result<number, Missing>>>();
		}

		// @ts-expect-error Gone is not one of the errors the result can hold
		isError(lookup(1), Gone);
	});

	test('what is left after isError narrows flows into the combinators', async () => {
		const three = (n: number): Result<number, Missing | Taken | Gone> =>
			n === 0 ? err(new Missing()) : n === 1 ? err(new Taken()) : ok(n);
		const r = three(1);
		if (isError(r, Missing)) throw new Error('expected Taken');

		const mapped = mapOk(r, (n) => String(n));
		assertTrue<Equal<ErrorOf<typeof mapped>, Taken | Gone>>();
		assertTrue<Equal<ValueOf<typeof mapped>, string>>();

		const renamed = mapErr(r, (e) => e.message);
		assertTrue<Equal<typeof renamed, Result<number, string>>>();

		const chained = await andThen(r, async (n): Promise<Result<string, Missing>> => ok(String(n)));
		assertTrue<Equal<ErrorOf<typeof chained>, Taken | Gone | Missing>>();

		type Rest = typeof r;
		const through = pipe(
			async (): Promise<Rest> => r,
			async (n): Promise<Result<string, Gone>> => ok(String(n)),
		);
		assertTrue<Equal<ErrorOf<Awaited<ReturnType<typeof through>>>, Taken | Gone>>();
		expect(await through()).toEqual(err(new Taken()));
	});

	test('a result whose type is inferred keeps every error through the combinators', async () => {
		// Like inTransaction: generic over the whole result, so the return type has no alias.
		const run = async <R extends Result<unknown, Missing | Taken | Gone>>(
			work: () => Promise<R>,
		): Promise<R> => work();
		const r = await run(async () => {
			if (Math.random() > 2) return err(new Missing());
			if (Math.random() > 2) return err(new Taken());
			return ok(1);
		});
		const renamed = mapErr(r, (e) => e.message);
		assertTrue<Equal<typeof renamed, Result<number, string>>>();
		const bumped = mapOk(r, (n) => n + 1);
		assertTrue<Equal<ErrorOf<typeof bumped>, Missing | Taken>>();
		expect(bumped).toEqual(ok(2));
	});

	test('pipe passes values along and stops at the first error', async () => {
		const parse = async (s: string): Promise<Result<number, Missing>> =>
			s === '' ? err(new Missing()) : ok(Number(s));
		const check = async (n: number): Promise<Result<number, Taken>> =>
			n === 1 ? err(new Taken()) : ok(n * 2);
		let reached = false;
		const show = async (n: number): Promise<Result<string, Gone>> => {
			reached = true;
			return ok(`n=${n}`);
		};
		const run = pipe(parse, check, show);

		expect(await run('4')).toEqual(ok('n=8'));
		expect(reached).toBe(true);

		reached = false;
		const stopped = await run('1');
		expect(!stopped.ok && stopped.error).toBeInstanceOf(Taken);
		expect(reached).toBe(false);

		assertTrue<Equal<ErrorOf<Awaited<ReturnType<typeof run>>>, Missing | Taken | Gone>>();
		assertTrue<Equal<ValueOf<Awaited<ReturnType<typeof run>>>, string>>();
	});

	test('all runs every function with the same arguments and returns each result', async () => {
		const seen: string[] = [];
		const first = async (id: string): Promise<Result<number, Missing>> => {
			seen.push(`first:${id}`);
			return ok(id.length);
		};
		const second = async (id: string): Promise<Result<string, Taken>> => {
			seen.push(`second:${id}`);
			return err(new Taken());
		};
		const third = async (): Promise<Result<boolean, never>> => ok(true);

		const [a, b, c] = await all(first, second, third)('abc');
		expect(a).toEqual(ok(3));
		expect(!b.ok && b.error).toBeInstanceOf(Taken);
		expect(c).toEqual(ok(true));
		expect(seen.sort()).toEqual(['first:abc', 'second:abc']);
		assertTrue<Equal<typeof a, Result<number, Missing>>>();
		assertTrue<Equal<typeof b, Result<string, Taken>>>();
	});

	test('unwrap returns the value or throws the error', async () => {
		const plain = unwrap(lookup(5));
		expect(plain).toBe(5);
		assertTrue<Equal<typeof plain, number>>();
		const promised = unwrap(Promise.resolve(lookup(5)));
		assertTrue<Equal<typeof promised, Promise<number>>>();
		expect(() => unwrap(lookup(0))).toThrow(Missing);
		expect(await unwrap(Promise.resolve(lookup(5)))).toBe(5);
		await expect(unwrap(Promise.resolve(lookup(1)))).rejects.toBeInstanceOf(Taken);
	});

	test('value reads a result that cannot fail', () => {
		expect(value(ok(3))).toBe(3);
		expect(() => value(err(new Gone()) as unknown as Result<number, never>)).toThrow(Gone);
	});

	test('orElse returns the fallback on an error result and on a rejection', async () => {
		expect(await orElse(Promise.resolve(lookup(5)), 9)).toBe(5);
		expect(await orElse(Promise.resolve(lookup(0)), 9)).toBe(9);
		expect(await orElse(Promise.reject(new Error('down')), 9)).toBe(9);
	});

	test('fn turns a throw into err(mapError(caught)) and passes the arguments on', async () => {
		const wrapped = fn(
			async (n: number) => {
				if (n < 0) throw new Error('negative');
				return n + 1;
			},
			(caught, n) => new Gone(`${n}: ${(caught as Error).message}`),
		);
		expect(await wrapped(1)).toEqual(ok(2));
		const failed = await wrapped(-1);
		expect(!failed.ok && failed.error).toBeInstanceOf(Gone);
		expect(!failed.ok && failed.error.message).toBe('-1: negative');
		assertTrue<Equal<typeof failed, Result<number, Gone>>>();
	});

	test('fn and exec require an error mapper', () => {
		// @ts-expect-error an edge wrapper always says which error a throw becomes
		void fn(async () => 1);
		// @ts-expect-error an edge wrapper always says which error a throw becomes
		void exec(async () => 1).catch(() => {});
	});

	test('exec runs the call once and maps a throw', async () => {
		let calls = 0;
		const fine = await exec(
			async () => {
				calls += 1;
				return 'fine';
			},
			() => new Gone(),
		);
		expect(fine).toEqual(ok('fine'));
		expect(calls).toBe(1);
		const failed = await exec(
			async () => {
				throw new Error('boom');
			},
			() => new Gone(),
		);
		expect(!failed.ok && failed.error).toBeInstanceOf(Gone);
	});

	test('forget never throws and logs a failure at warn', async () => {
		const { logger, lines } = captureLogger();
		expect(() =>
			forget(
				logger,
				async (reason: string) => {
					throw new Error(reason);
				},
				'boom',
			),
		).not.toThrow();
		await sleep(0);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({
			level: 40,
			msg: 'background work failed',
			err: { message: 'boom' },
		});
	});

	test('forget catches and logs a synchronous throw from work', async () => {
		const { logger, lines } = captureLogger();
		const work = (): Promise<unknown> => {
			throw new Error('sync boom');
		};
		expect(() => forget(logger, work)).not.toThrow();
		await sleep(0);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ level: 40, err: { message: 'sync boom' } });
	});

	test('forget never escapes when the logger itself throws', async () => {
		let rejected = false;
		const onRejection = () => {
			rejected = true;
		};
		process.on('unhandledRejection', onRejection);
		try {
			const log = {
				warn: () => {
					throw new Error('logger down');
				},
			};
			forget(log, async () => {
				throw new Error('boom');
			});
			await sleep(0);
			expect(rejected).toBe(false);
		} finally {
			process.off('unhandledRejection', onRejection);
		}
	});

	test('forget logs nothing when the work succeeds', async () => {
		const { logger, lines } = captureLogger();
		forget(logger, async () => 'done');
		await sleep(0);
		expect(lines).toEqual([]);
	});
});
