import { metrics, SpanStatusCode } from '@opentelemetry/api';
import type { Logger } from '@starter/core';
import { LATENCY_BUCKETS_S } from '@starter/lib/metrics';
import { SpanKind, traced } from '@starter/lib/tracing';
import { defineMiddleware } from 'hono/handler';
import { routePath } from 'hono/route';
import type { AppEnv } from '../types.ts';

const SAFE_REQUEST_ID = /^[\w.:-]{1,128}$/;

/** A request id, a server span, a duration metric, the deadline signal and one access-log line. */
export function observe(logger: Logger, timeoutMs: number) {
	const duration = metrics.getMeter('starter').createHistogram('http.server.request.duration', {
		unit: 's',
		advice: { explicitBucketBoundaries: LATENCY_BUCKETS_S },
	});
	return defineMiddleware<AppEnv>(async (c, next) => {
		const incoming = c.req.header('x-request-id');
		const requestId = incoming && SAFE_REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
		c.set('requestId', requestId);
		c.set('signal', AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(timeoutMs)]));
		c.header('x-request-id', requestId);
		if (c.req.path.startsWith('/health/')) return next();

		const started = performance.now();
		await traced(
			`${c.req.method} ${c.req.path}`,
			async (span) => {
				await next();
				// The route template, never the path: an id in it would make every request a new series.
				const route = routePath(c, -1);
				const labels = {
					'http.request.method': c.req.method,
					'http.route': route,
					'http.response.status_code': c.res.status,
				};
				span.updateName(`${c.req.method} ${route}`);
				span.setAttributes(labels);
				if (c.res.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
				duration.record((performance.now() - started) / 1000, labels);
				logger.info(
					{
						requestId,
						method: c.req.method,
						path: c.req.path,
						status: c.res.status,
						ms: Math.round(performance.now() - started),
					},
					'request',
				);
			},
			{ kind: SpanKind.SERVER },
		);
	});
}
