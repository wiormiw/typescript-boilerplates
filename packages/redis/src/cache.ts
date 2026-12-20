import type { Cache, Logger } from '@starter/core';
import { Singleflight } from '@starter/lib/singleflight';
import { traced } from '@starter/lib/tracing';
import type { RedisClient } from './client.ts';

export interface CacheOptions {
	readonly ttlS: number;
	/** The most entries kept in process memory. */
	readonly maxLocal: number;
	/**
	 * The longest a pod may go without asking Redis for a namespace's version. A pod normally learns of a
	 * change from a push within milliseconds; this bounds how stale it can be if that push is lost.
	 */
	readonly maxStaleS: number;
}

const CHANNEL = 'cache-invalidated';
/** Versions remembered per pod, so a deployment with many tenants cannot grow this without limit. */
const MAX_VERSIONS = 10_000;

/**
 * Two levels (process memory, then Redis) with one load per key however many callers ask at once.
 *
 * Every key carries its namespace's version. Changing data bumps the version in Redis and publishes it, and
 * every pod updates its own copy, so the old entries stop matching at once. A read served from memory makes
 * no Redis call. Like a backplane, a push can be lost; unlike one, the damage is bounded, because a pod
 * asks Redis again after `maxStaleS` and from then on is right.
 */
export async function hybridCache(
	redis: RedisClient,
	logger: Logger,
	{ ttlS, maxLocal, maxStaleS }: CacheOptions,
): Promise<Cache> {
	const local = new Map<string, { value: unknown; until: number }>();
	const versions = new Map<string, { value: number; checkedAt: number }>();
	const flights = new Singleflight();
	const never = new AbortController().signal;

	const remember = (key: string, value: unknown) => {
		local.delete(key);
		local.set(key, { value, until: performance.now() + ttlS * 1000 });
		if (local.size > maxLocal) local.delete(local.keys().next().value!);
	};

	/**
	 * A push or this pod's own change only ever moves a version forward. What Redis itself says wins (`fromRedis`),
	 * so a Redis that restarted empty, with counters back at 0, is followed instead of ignored.
	 */
	const know = (namespace: string, version: number, fromRedis = false) => {
		const known = versions.get(namespace);
		versions.delete(namespace);
		versions.set(namespace, {
			value: fromRedis ? version : Math.max(version, known?.value ?? 0),
			checkedAt: performance.now(),
		});
		if (versions.size > MAX_VERSIONS) versions.delete(versions.keys().next().value!);
	};

	const versionOf = async (namespace: string): Promise<number> => {
		const known = versions.get(namespace);
		if (known && performance.now() - known.checkedAt < maxStaleS * 1000) return known.value;
		know(namespace, Number(await redis.send('GET', [`version:${namespace}`])) || 0, true);
		return versions.get(namespace)!.value;
	};

	await redis.subscribe(CHANNEL, (message) => {
		try {
			const { namespace, version } = JSON.parse(message) as { namespace: string; version: number };
			// A namespace this pod has never read has no entries here to fix.
			if (versions.has(namespace)) know(namespace, version);
		} catch (error) {
			logger.warn({ err: error }, 'cache push ignored');
		}
	});

	return {
		// One span per lookup says where the answer came from: process memory, Redis, or `load`.
		get: <T>(namespace: string, key: string, load: () => Promise<T>): Promise<T> =>
			traced('cache.get', async (span) => {
				let full: string;
				try {
					full = `cache:${namespace}:${await versionOf(namespace)}:${key}`;
				} catch (error) {
					logger.warn({ err: error }, 'cache unavailable; loading directly');
					span.setAttribute('cache.result', 'bypassed');
					return load();
				}
				const hit = local.get(full);
				if (hit && hit.until > performance.now()) {
					local.delete(full); // re-insert, so the oldest entry dropped is the least recently used
					local.set(full, hit);
					span.setAttribute('cache.result', 'memory');
					return hit.value as T;
				}
				return flights.run(
					full,
					async () => {
						const stored = await redis.send('GET', [full]).catch(() => null);
						span.setAttribute('cache.result', typeof stored === 'string' ? 'redis' : 'loaded');
						const value = typeof stored === 'string' ? (JSON.parse(stored) as T) : await load();
						remember(full, value);
						// Jitter, so entries written together do not all expire together.
						const ttl = Math.ceil(ttlS * (1 + Math.random() * 0.2));
						if (typeof stored !== 'string')
							await redis
								.send('SET', [full, JSON.stringify(value), 'EX', String(ttl)])
								.catch(() => {});
						return value;
					},
					never,
				);
			}),
		invalidate: (namespace) =>
			traced('cache.invalidate', async () => {
				try {
					const version = Number(await redis.send('INCR', [`version:${namespace}`]));
					// This pod is right at once, and INCR is Redis's own answer; the others learn from the push.
					know(namespace, version, true);
					await redis.send('PUBLISH', [CHANNEL, JSON.stringify({ namespace, version })]);
				} catch (error) {
					// Entries stay stale until `maxStaleS` or their expiry, which both bound it.
					logger.warn({ err: error }, 'cache invalidation failed');
				}
			}),
	};
}
