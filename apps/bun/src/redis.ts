import type { RedisResource, RuntimeParts } from '@starter/server';

/** Two Bun.RedisClient connections, one for commands and one for subscriptions, not yet connected. */
export function openRedis(): RuntimeParts['openRedis'] {
	return (url: string): RedisResource => {
		const client = new Bun.RedisClient(url);
		const subscriber = new Bun.RedisClient(url);
		return {
			name: 'redis',
			async start() {
				await client.connect();
				await subscriber.connect();
			},
			check: async () => ({ ok: (await client.ping()) === 'PONG' }),
			send: (command, args) => client.send(command, args),
			subscribe: async (channel, listener) =>
				void (await subscriber.subscribe(channel, (message) => listener(message))),
			async [Symbol.asyncDispose]() {
				client.close();
				subscriber.close();
			},
		};
	};
}
