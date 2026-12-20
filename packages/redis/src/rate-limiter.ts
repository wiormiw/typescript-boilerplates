import type { Logger, RateLimiter } from '@starter/core';
import type { RedisClient } from './client.ts';

/** A token bucket, checked and taken in one atomic step, on the server's clock. */
const TOKEN_BUCKET = `
local capacity, window_ms = tonumber(ARGV[1]), tonumber(ARGV[2]) * 1000
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local rate = capacity / window_ms
local state = redis.call('HMGET', KEYS[1], 'tokens', 'at')
local tokens, at = tonumber(state[1]) or capacity, tonumber(state[2]) or now
tokens = math.min(capacity, tokens + math.max(0, now - at) * rate)
local wait_ms = 0
if tokens >= 1 then tokens = tokens - 1 else wait_ms = math.ceil((1 - tokens) / rate) end
redis.call('HSET', KEYS[1], 'tokens', tostring(tokens), 'at', now)
redis.call('PEXPIRE', KEYS[1], window_ms)
return wait_ms`;

/** Fails open: an outage of the limiter must not become an outage of the API. */
export function rateLimiter(redis: RedisClient, logger: Logger): RateLimiter {
	return {
		async consume(key, { max, windowS }) {
			try {
				const waitMs = Number(
					await redis.send('EVAL', [
						TOKEN_BUCKET,
						'1',
						`limit:${key}`,
						String(max),
						String(windowS),
					]),
				);
				return { allowed: waitMs === 0, retryAfterS: Math.ceil(waitMs / 1000) };
			} catch (error) {
				logger.warn({ err: error }, 'rate limit unavailable; request let through');
				return { allowed: true, retryAfterS: 0 };
			}
		},
	};
}
