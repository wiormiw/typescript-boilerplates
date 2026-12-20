import type { Logger } from '@starter/core';
import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { afterAll, describe, expect, it } from 'vitest';
import { hybridCache, type RedisClient } from '../src/index.ts';

const logger = { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger;
const connections: { close(): unknown }[] = [];

const connect = async () => {
	const client = createClient({ url: 'redis://127.0.0.1:4779' });
	client.on('error', () => {});
	await client.connect();
	connections.push(client);
	return client;
};
afterAll(() => Promise.all(connections.map((connection) => connection.close())));

interface PodOptions {
	readonly maxStaleS?: number;
	/** A pod that never hears the push, as if its subscription had dropped. */
	readonly deaf?: boolean;
}

/** One pod: its own connections to the shared Valkey, its own memory, and a record of what it sent. */
async function pod({ maxStaleS = 60, deaf = false }: PodOptions = {}) {
	const [client, subscriber] = [await connect(), await connect()];
	const sent: string[] = [];
	const redis: RedisClient = {
		send: (command, args) => (sent.push(command), client.sendCommand([command, ...args])),
		subscribe: async (channel, listener) => {
			if (!deaf) await subscriber.subscribe(channel, listener);
		},
	};
	const cache = await hybridCache(redis, logger, { ttlS: 60, maxLocal: 100, maxStaleS });
	return { cache, sent };
}

const namespace = () => `test:${randomUUID()}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually<T>(read: () => Promise<T>, expected: T, ms = 2000) {
	const end = performance.now() + ms;
	let last = await read();
	while (last !== expected && performance.now() < end) {
		await sleep(10);
		last = await read();
	}
	return last;
}

describe('hybrid cache across pods', () => {
	it('shows a change made on another pod within milliseconds, by push', async () => {
		const [a, b] = [await pod(), await pod()];
		const ns = namespace();
		let stored = 'v1';
		const load = async () => stored;

		expect(await a.cache.get(ns, 'k', load)).toBe('v1');
		stored = 'v2';
		// Nothing has told pod A otherwise, and its memory is valid.
		expect(await a.cache.get(ns, 'k', load)).toBe('v1');

		await b.cache.invalidate(ns);

		// `maxStaleS` is a minute here, so only the push can explain pod A catching up.
		expect(await eventually(() => a.cache.get(ns, 'k', load), 'v2')).toBe('v2');
	});

	it('is right at once on the pod that made the change', async () => {
		const { cache } = await pod();
		const ns = namespace();
		let stored = 'v1';
		const load = async () => stored;
		await cache.get(ns, 'k', load);
		stored = 'v2';
		await cache.invalidate(ns);
		expect(await cache.get(ns, 'k', load)).toBe('v2');
	});

	it('bounds the damage of a lost push: a deaf pod is stale for at most maxStaleS', async () => {
		const [deaf, other] = [await pod({ deaf: true, maxStaleS: 0.3 }), await pod()];
		const ns = namespace();
		let stored = 'v1';
		const load = async () => stored;
		await deaf.cache.get(ns, 'k', load);
		stored = 'v2';
		await other.cache.invalidate(ns);
		await sleep(100);

		expect(await deaf.cache.get(ns, 'k', load)).toBe('v1'); // inside the window: still stale
		await sleep(300);
		expect(await deaf.cache.get(ns, 'k', load)).toBe('v2'); // asked Redis again: right
	});

	it('makes no Redis call for a read served from memory, and three for a miss', async () => {
		const { cache, sent } = await pod();
		const ns = namespace();
		const load = async () => 'value';

		await cache.get(ns, 'k', load);
		expect(sent).toEqual(['GET', 'GET', 'SET']); // the version, the entry, the store
		sent.length = 0;

		await cache.get(ns, 'k', load);
		expect(sent).toEqual([]);
	});

	it('loads once for many callers asking at the same moment', async () => {
		const { cache } = await pod();
		const ns = namespace();
		let loads = 0;
		const load = async () => (await sleep(30), ++loads);
		const results = await Promise.all(Array.from({ length: 20 }, () => cache.get(ns, 'k', load)));
		expect(loads).toBe(1);
		expect(new Set(results).size).toBe(1);
	});
});

describe('a Redis that lost its counters', () => {
	it('is followed back down, so the next change is not hidden', async () => {
		const redis = await connect();
		const a = await pod({ maxStaleS: 0.2 });
		const ns = namespace();
		for (let i = 0; i < 3; i++) await a.cache.invalidate(ns); // this pod now remembers version 3
		let stored = 'old';
		expect(await a.cache.get(ns, 'k', async () => stored)).toBe('old');
		await redis.del(`version:${ns}`); // a restart without persistence: the counter is gone
		await sleep(300); // past maxStaleS, so the pod asks Redis again and hears 0
		stored = 'new';
		await a.cache.invalidate(ns); // Redis says 1, below the 3 this pod used to remember
		expect(await a.cache.get(ns, 'k', async () => stored)).toBe('new');
	});
});
