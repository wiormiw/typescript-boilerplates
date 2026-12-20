import { describe, expect, test } from 'vitest';
import { type HealthResult, type Resource, Resources } from '../src/lifecycle.ts';

const signal = new AbortController().signal;

function fake(name: string, order: string[] = [], overrides: Partial<Resource> = {}): Resource {
	return {
		name,
		async [Symbol.asyncDispose]() {
			order.push(`dispose:${name}`);
		},
		...overrides,
	};
}

describe('Resources', () => {
	test('start starts the resource, then keeps it', async () => {
		const order: string[] = [];
		const resources = new Resources();
		const good = fake('good', order, {
			async start() {
				order.push('start:good');
			},
		});
		expect(await resources.start(good, signal)).toBe(good);
		expect(resources.names()).toEqual(['good']);
		expect(order).toEqual(['start:good']);
	});

	test('one that fails to start is released at once, not kept, and its start error is thrown', async () => {
		const order: string[] = [];
		const resources = new Resources();
		const boom = new Error('start failed');
		const bad = fake('bad', order, {
			start: () => Promise.reject(boom),
			[Symbol.asyncDispose]: async () => {
				order.push('dispose:bad');
				throw new Error('dispose failed too');
			},
		});
		await expect(resources.start(bad, signal)).rejects.toBe(boom);
		expect(resources.names()).toEqual([]);
		expect(order).toEqual(['dispose:bad']);
	});

	test('start rejects with the reason, without starting, when the signal is already aborted', async () => {
		const resources = new Resources();
		const reason = new Error('aborted');
		let started = false;
		const late = fake('late', [], {
			async start() {
				started = true;
			},
		});
		await expect(resources.start(late, AbortSignal.abort(reason))).rejects.toBe(reason);
		expect(started).toBe(false);
		expect(resources.names()).toEqual([]);
	});

	test('drainAll drains newest first and skips resources without drain', async () => {
		const order: string[] = [];
		const resources = new Resources();
		const draining = (name: string) =>
			fake(name, [], {
				async drain() {
					order.push(name);
				},
			});
		await resources.start(draining('a'), signal);
		await resources.start(fake('plain'), signal);
		await resources.start(draining('c'), signal);
		await resources.drainAll(signal);
		expect(order).toEqual(['c', 'a']);
	});

	test('drainAll continues past failing drains and throws them together', async () => {
		const order: string[] = [];
		const resources = new Resources();
		const draining = (name: string, fail: boolean) =>
			fake(name, [], {
				async drain() {
					order.push(name);
					if (fail) throw new Error(`${name} failed`);
				},
			});
		await resources.start(draining('a', false), signal);
		await resources.start(draining('b', true), signal);
		await resources.start(draining('c', true), signal);
		const error = await resources.drainAll(signal).catch((e: unknown) => e);
		expect(order).toEqual(['c', 'b', 'a']);
		expect(error).toBeInstanceOf(AggregateError);
		expect((error as AggregateError).errors).toHaveLength(2);
	});

	test('a single drain failure is thrown as itself', async () => {
		const resources = new Resources();
		const boom = new Error('only one');
		await resources.start(fake('a', [], { drain: () => Promise.reject(boom) }), signal);
		await expect(resources.drainAll(signal)).rejects.toBe(boom);
	});

	test('checkAll runs checks at once and turns a throwing check into { ok: false, detail }', async () => {
		const resources = new Resources();
		const started: string[] = [];
		const gate = Promise.withResolvers<void>();
		await resources.start(
			fake('slow', [], {
				async check(): Promise<HealthResult> {
					started.push('slow');
					await gate.promise;
					return { ok: true };
				},
			}),
			signal,
		);
		await resources.start(
			fake('broken', [], {
				async check(): Promise<HealthResult> {
					started.push('broken');
					throw new Error('db down');
				},
			}),
			signal,
		);
		await resources.start(fake('plain'), signal);
		const pending = resources.checkAll(signal);
		await Promise.resolve();
		await Promise.resolve();
		// Both started before the slow one finished: they run at once.
		expect(started.toSorted()).toEqual(['broken', 'slow']);
		gate.resolve();
		expect(await pending).toEqual({ slow: { ok: true }, broken: { ok: false, detail: 'db down' } });
	});
});
