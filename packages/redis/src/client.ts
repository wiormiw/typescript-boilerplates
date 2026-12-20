// Valkey or Redis behind two small operations, so `node-redis` and `Bun.redis` both fit.
export interface RedisClient {
	send(command: string, args: string[]): Promise<unknown>;
	subscribe(channel: string, listener: (message: string) => void): Promise<void>;
}
