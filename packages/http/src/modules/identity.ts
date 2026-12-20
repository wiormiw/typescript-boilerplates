import type { IdentityModule, RateLimiter } from '@starter/core';
import type { Hono } from 'hono';
import { problem } from '../reply.ts';
import { publicRoute, route } from '../routes.ts';
import type { AppEnv } from '../types.ts';

/** Our own routes: they need a tenant and a role, which the auth library knows nothing about. */
export const identityRoutes = (identity: IdentityModule) => [
	publicRoute('post', '/auth/register', identity.register, { status: 201 }),
	route('get', '/api/me', identity.me),
	route('post', '/api/members', identity.addMember, { status: 201 }),
];

/** Per email address, shared by every instance. Guessing a password or a code, and mailing someone, are all capped. */
const THROTTLED: Record<string, { max: number; windowS: number }> = {
	'/auth/sign-in/email': { max: 10, windowS: 300 },
	'/auth/sign-in/email-otp': { max: 10, windowS: 300 },
	'/auth/email-otp/send-verification-otp': { max: 5, windowS: 900 },
	'/auth/request-password-reset': { max: 5, windowS: 3600 },
};

export interface AuthEndpoints {
	readonly handler: (request: Request) => Promise<Response>;
	readonly limiter: RateLimiter;
	readonly digest: (value: string) => string;
}

/**
 * Everything else under `/auth` is the auth library's: sign-in, sign-out, sessions, two-factor, one-time codes,
 * password reset and Google. Mounted after `identityRoutes`, so `/auth/register` stays ours.
 */
export function authEndpoints(app: Hono<AppEnv>, { handler, limiter, digest }: AuthEndpoints) {
	// The library also reads form bodies, which the throttle below cannot see into: refuse them.
	app.post('/auth/*', (c, next) =>
		c.req.header('content-type')?.toLowerCase().startsWith('application/json')
			? next()
			: problem(c, 415, 'unsupported_media_type'),
	);
	for (const [path, rule] of Object.entries(THROTTLED)) {
		app.post(path, async (c, next) => {
			const sent: unknown = await c.req.raw
				.clone()
				.json()
				.catch(() => null);
			const email = (sent as { email?: unknown } | null)?.email;
			if (typeof email === 'string') {
				const { allowed, retryAfterS } = await limiter.consume(
					`auth:${path}:${digest(email.trim().toLowerCase())}`,
					rule,
				);
				if (!allowed) {
					c.header('retry-after', String(retryAfterS));
					return problem(c, 429, 'rate_limited');
				}
			}
			return next();
		});
	}
	app.on(['GET', 'POST'], '/auth/*', (c) => handler(c.req.raw));
}
