import type { Logger, Realtime, UserId } from '@starter/core';
import { consumed, currentTraceparent, traced } from '@starter/lib/tracing';
import type { RedisClient } from './client.ts';

const CHANNEL = 'realtime';

/**
 * One subscription per process; each message is handed to that user's streams on this pod. The trace
 * travels with the message, so a push shows up in the trace of the request that caused it.
 */
export async function redisRealtime(redis: RedisClient, logger: Logger): Promise<Realtime> {
	const listeners = new Map<string, Set<(data: string) => void>>();
	await redis.subscribe(CHANNEL, (message) => {
		let parsed: { userId: string; data: object; traceparent?: string };
		try {
			parsed = JSON.parse(message);
		} catch (error) {
			// A throw here would escape the Redis client's callback and take the process down.
			return logger.warn({ err: error }, 'realtime message ignored');
		}
		const { userId, data, traceparent } = parsed;
		const here = listeners.get(userId);
		// Every pod hears every message; only the pod holding this user's connection has work and a span.
		if (!here || here.size === 0) return;
		const text = JSON.stringify(data);
		void consumed('realtime.deliver', traceparent, async () => {
			for (const listener of here) listener(text);
		}).catch((error: unknown) => logger.warn({ err: error }, 'realtime delivery failed'));
	});
	return {
		publish: (userId: UserId, data) =>
			traced('realtime.publish', async () => {
				await redis
					.send('PUBLISH', [
						CHANNEL,
						JSON.stringify({ userId, data, traceparent: currentTraceparent() }),
					])
					.catch((error: unknown) => logger.warn({ err: error }, 'realtime publish failed'));
			}),
		subscribe(userId, listener) {
			const set = listeners.get(userId) ?? new Set();
			listeners.set(userId, set.add(listener));
			return () => {
				set.delete(listener);
				if (set.size === 0) listeners.delete(userId);
			};
		},
	};
}
