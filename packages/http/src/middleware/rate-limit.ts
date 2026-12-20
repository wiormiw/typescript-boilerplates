import type { RateLimiter } from '@starter/core';
import { defineMiddleware } from 'hono/handler';
import { problem } from '../reply.ts';
import type { AppEnv } from '../types.ts';

export interface RateRule {
	readonly max: number;
	readonly windowS: number;
}

export const rateLimit = (
	limiter: RateLimiter,
	rule: RateRule,
	key: (c: Parameters<Parameters<typeof defineMiddleware<AppEnv>>[0]>[0]) => string,
) =>
	defineMiddleware<AppEnv>(async (c, next) => {
		const { allowed, retryAfterS } = await limiter.consume(key(c), rule);
		if (allowed) return next();
		c.header('retry-after', String(retryAfterS));
		return problem(c, 429, 'rate_limited');
	});
