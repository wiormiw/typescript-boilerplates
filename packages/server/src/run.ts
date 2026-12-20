import { createApp, createLocales } from '@starter/http';
import { untilAborted } from '@starter/lib/abort';
import { handleSignals, Lifecycle, Resources } from '@starter/lib/lifecycle';
import { createLogger } from '@starter/lib/log';
import { runtimeMetrics } from '@starter/lib/runtime-metrics';
import { startTelemetry } from '@starter/lib/telemetry';
import { readCatalogs } from '@starter/system';
// <feature:billing>
import { verifySignature } from '@starter/system';
// </feature>
import { setTimeout as sleep } from 'node:timers/promises';
import { forwardedClient } from './client-ip.ts';
import { readConfig } from './config.ts';
import { serverContainer } from './container.ts';
import type { RuntimeModule, Server } from './runtime.ts';

/** Start in order, serve, and on a signal drain and release in reverse. The same for every runtime. */
export async function run(
	runtime: RuntimeModule,
	env: Record<string, string | undefined>,
): Promise<void> {
	const config = readConfig(env);
	// Read first: a missing or broken catalog should stop the start, not the first error response.
	const locales = createLocales(await readCatalogs(config.LOCALES_DIRECTORY));
	const telemetry = startTelemetry({
		serviceName: 'starter',
		environment: config.NODE_ENV,
		endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
		sampleRatio: config.OTEL_TRACE_SAMPLE_RATIO,
		metricIntervalMs: config.OTEL_METRIC_INTERVAL_MS,
	});
	const logger = createLogger({
		level: config.LOG_LEVEL,
		service: 'starter',
		environment: config.NODE_ENV,
		otelLogger: telemetry.logger,
	});
	const lifecycle = new Lifecycle(logger);
	const resources = new Resources();
	// <feature:notifications>
	const closing = new AbortController();
	// </feature>
	const metrics = runtimeMetrics();
	const startup = lifecycle.linkedSignal(config.STARTUP_TIMEOUT_MS);
	// Building it builds nothing yet: pieces are made when first asked for, below.
	const container = serverContainer({ config, logger, resources, startup }, runtime);
	let server: Server | undefined;

	handleSignals({
		logger,
		hardExitMs: config.SHUTDOWN_TIMEOUT_MS,
		shutdown: async (reason) => {
			lifecycle.beginDraining(reason);
			if (server) {
				await sleep(config.PRE_STOP_DELAY_MS);
				// <feature:notifications>
				closing.abort();
				// </feature>
				const drained = await Promise.race([
					server.stop().then(() => true),
					sleep(config.DRAIN_TIMEOUT_MS, false, { ref: false }),
				]);
				if (!drained) await server.stop(true);
			}
			await resources.drainAll(AbortSignal.timeout(config.DRAIN_TIMEOUT_MS));
			lifecycle.abort(reason);
			// Releases everything it built, newest first, and waits for anything still starting.
			await container.dispose();
			lifecycle.markStopped();
			metrics[Symbol.dispose]();
			await telemetry[Symbol.asyncDispose]();
		},
	});

	// Asking for a piece builds it and whatever it needs, so the API's dependencies start here.
	const modules = await container.getAsync('modules');
	if (config.ROLE !== 'api') await container.getAsync('worker');
	const auth = await container.getAsync('auth');

	const ready = async () => {
		if (!lifecycle.isReady()) return false;
		const signal = AbortSignal.timeout(config.HEALTH_CHECK_TIMEOUT_MS);
		const checks = await untilAborted(resources.checkAll(signal), signal).catch(() => undefined);
		return checks !== undefined && Object.values(checks).every((check) => check.ok);
	};

	const rule = (max: number) => ({ max, windowS: config.RATE_LIMIT_WINDOW_S });
	const app = createApp({
		locales,
		modules,
		logger,
		ready,
		authenticate: auth.authenticate,
		authHandler: auth.handler,
		digest: container.get('vault').digest,
		limiter: await container.getAsync('limiter'),
		idempotency: await container.getAsync('idempotency'),
		// <feature:notifications>
		realtime: await container.getAsync('realtime'),
		closing: closing.signal,
		upgradeWebSocket: container.get('upgradeWebSocket'),
		// </feature>
		clientIp: (c) =>
			forwardedClient(c.req.header('x-forwarded-for'), config.TRUSTED_PROXY_HOPS) ??
			container.get('clientIp')(c),
		// <feature:billing>
		verifyPayment: (body, signature) =>
			verifySignature(config.PAYMENT_WEBHOOK_SECRET, body, signature),
		// </feature>
		options: {
			allowedOrigins: config.CORS_ORIGINS,
			requestTimeoutMs: config.REQUEST_TIMEOUT_MS,
			rate: rule(config.RATE_LIMIT_MAX),
			anonymousRate: rule(config.AUTH_RATE_LIMIT_MAX),
			docs: config.API_DOCS,
		},
	});
	server = await container.get('listen')(app, config.PORT);
	lifecycle.markReady();
	logger.info({ port: server.port }, 'listening');
}
