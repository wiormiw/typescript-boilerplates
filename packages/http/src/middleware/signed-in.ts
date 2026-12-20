import { defineMiddleware } from 'hono/handler';
import type { Authenticate } from '../auth.ts';
import { problem } from '../reply.ts';
import type { AppEnv } from '../types.ts';

export const signedIn = (authenticate: Authenticate) =>
	defineMiddleware<AppEnv>(async (c, next) => {
		const identity = await authenticate(c.req.header('authorization'));
		if (!identity) return problem(c, 401, 'unauthorized', 'unauthenticated');
		c.set('context', { ...identity, signal: c.var.signal });
		await next();
	});
