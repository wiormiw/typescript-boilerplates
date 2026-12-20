import type { Logger, RedisResource, RuntimeParts } from '@starter/server';
import { createClient } from 'redis';

/** Two node-redis connections, one for commands and one for subscriptions, not yet connected. */
export function openRedis(logger: Logger): RuntimeParts['openRedis'] {
	return (url: string): RedisResource => {
		// Without an offline queue, commands fail at once while disconnected, so the callers' fallbacks take over.
		const client = createClient({
			url,
			disableOfflineQueue: true,
			socket: { connectTimeout: 1000, reconnectStrategy: (tries) => Math.min(tries * 100, 3000) },
		});
		// A duplicate shares the settings, and resubscribes by itself after a reconnect.
		const subscriber = client.duplicate();
		for (const connection of [client, subscriber])
			connection.on('error', (err) => logger.warn({ err }, 'redis error'));
		return {
			name: 'redis',
			async start() {
				await client.connect();
				await subscriber.connect();
			},
			check: async () => ({ ok: (await client.ping()) === 'PONG' }),
			send: (command, args) =>
				client.sendCommand([command, ...args], { abortSignal: AbortSignal.timeout(1000) }),
			subscribe: (channel, listener) =>
				subscriber.subscribe(channel, (message) => listener(message)),
			async [Symbol.asyncDispose]() {
				client.destroy();
				subscriber.destroy();
			},
		};
	};
}
