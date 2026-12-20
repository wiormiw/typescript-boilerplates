import type { IdempotencyStore } from '@starter/core';
import { defineMiddleware } from 'hono/handler';
import { problem } from '../reply.ts';
import type { AppEnv } from '../types.ts';

const sha256 = async (text: string) =>
	Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString(
		'hex',
	);

/** A POST repeated with the same `Idempotency-Key` gets the first answer instead of running again. */
export const idempotent = (store: IdempotencyStore) =>
	defineMiddleware<AppEnv>(async (c, next) => {
		const header = c.req.header('idempotency-key');
		if (c.req.method !== 'POST' || !header) return next();
		if (header.length > 200) return problem(c, 400, 'validation', 'idempotency.key_too_long');
		const { context } = c.var;
		const scope = { tenantId: context.tenantId, userId: context.userId };
		const key = `${context.userId}:${header}`;
		const body = Buffer.from(await c.req.raw.clone().arrayBuffer()).toString('base64');
		const begun = await store.begin(scope, key, await sha256(`${c.req.path}\n${body}`));
		if (begun.state === 'mismatch') return problem(c, 409, 'conflict', 'idempotency.key_reused');
		if (begun.state === 'busy') return problem(c, 409, 'conflict', 'idempotency.in_progress');
		if (begun.state === 'done') {
			const { status, body: stored, contentType } = begun.response;
			return new Response(stored || null, {
				status,
				headers: { 'content-type': contentType, 'idempotency-replayed': 'true' },
			});
		}
		let finished = false;
		try {
			await next();
			// A server error or a throttle may succeed next time, so it is not remembered.
			if (c.res.status < 500 && c.res.status !== 429) {
				await store.complete(scope, key, {
					status: c.res.status,
					contentType: c.res.headers.get('content-type') ?? '',
					body: await c.res.clone().text(),
				});
				finished = true;
			}
		} finally {
			if (!finished) await store.release(scope, key);
		}
	});
