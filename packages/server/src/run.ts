import type { PasswordHasher } from '@starter/core';
import { createApp, createLocales, type HttpDeps } from '@starter/http';
import { untilAborted } from '@starter/lib/abort';
import { handleSignals, Lifecycle, ResourceStack, type Resource } from '@starter/lib/lifecycle';
import { createLogger, type Logger } from '@starter/lib/log';
import { runtimeMetrics } from '@starter/lib/runtime-metrics';
import { startTelemetry } from '@starter/lib/telemetry';
import { kafkaBroker, memoryBroker, rabbitBroker } from '@starter/messaging';
import { workQueue, type Database } from '@starter/postgres';
import type { RedisClient } from '@starter/redis';
// <feature:notifications>
import { redisRealtime } from '@starter/redis';
// </feature>
import { hybridCache } from '@starter/redis';
import { readCatalogs } from '@starter/system';
// <feature:billing>
import { verifySignature } from '@starter/system';
// </feature>
import { setTimeout as sleep } from 'node:timers/promises';
import { forwardedClient } from './client-ip.ts';
import { compose } from './compose.ts';
import { readConfig, type Config } from './config.ts';
import { worker } from './worker.ts';

export interface Server {
	readonly port: number;
	/** Resolves when in-flight requests have finished. `force` cuts them off. */
	stop(force?: boolean): Promise<void>;
}

/** Everything a runtime has to supply. This interface is the whole difference between Node and Bun. */
export interface Runtime {
	database(
		url: string,
		config: Config,
		logger: Logger,
	): Resource & {
		readonly db: Database;
		/** Whether the driver's error means a rolled-back transaction that is safe to retry. */
		readonly isTransient: (error: unknown) => boolean;
	};
	redis(url: string, logger: Logger): Resource & RedisClient;
	readonly hasher: PasswordHasher;
	// <feature:notifications>
	readonly upgradeWebSocket: HttpDeps['upgradeWebSocket'];
	// </feature>
	readonly clientIp: HttpDeps['clientIp'];
	newId(): string;
	listen(app: ReturnType<typeof createApp>, port: number): Promise<Server>;
}

/** Start in order, serve, and on a signal drain and release in reverse. The same for every runtime. */
/** RabbitMQ, Kafka, or none, which handles events inside this process. */
function chooseBroker(config: Config, logger: Logger) {
	if (config.AMQP_URL) return rabbitBroker(config.AMQP_URL, logger);
	if (config.KAFKA_BROKERS.length > 0) return kafkaBroker(config.KAFKA_BROKERS, logger);
	return memoryBroker();
}

export async function run(
	runtime: Runtime,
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
	const resources = new ResourceStack();
	// <feature:notifications>
	const closing = new AbortController();
	// </feature>
	const metrics = runtimeMetrics();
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
			await resources[Symbol.asyncDispose]();
			lifecycle.markStopped();
			metrics[Symbol.dispose]();
			await telemetry[Symbol.asyncDispose]();
		},
	});

	const startup = lifecycle.linkedSignal(config.STARTUP_TIMEOUT_MS);
	const database = await resources.add(
		runtime.database(config.DATABASE_URL, config, logger),
		startup,
	);
	const workerDatabase = await resources.add(
		{ ...runtime.database(config.DATABASE_WORKER_URL, config, logger), name: 'worker-database' },
		startup,
	);
	const redis = await resources.add(runtime.redis(config.REDIS_URL, logger), startup);
	const broker = await resources.add(chooseBroker(config, logger), startup);
	const cache = await hybridCache(redis, logger, {
		ttlS: config.CACHE_TTL_S,
		maxLocal: 1000,
		maxStaleS: config.CACHE_MAX_STALE_S,
	});
	// <feature:notifications>
	const realtime = await redisRealtime(redis, logger);
	// </feature>

	const { modules, ...http } = compose({
		config,
		db: database.db,
		isTransient: database.isTransient,
		redis,
		cache,
		// <feature:notifications>
		realtime,
		// </feature>
		logger,
		newId: runtime.newId,
		hasher: runtime.hasher,
	});
	if (config.ROLE !== 'api') {
		await resources.add(
			worker({
				queue: workQueue(workerDatabase.db),
				broker,
				modules,
				logger,
				intervalMs: config.WORKER_INTERVAL_MS,
			}),
			startup,
		);
	}

	const ready = async () => {
		if (!lifecycle.isReady()) return false;
		const signal = AbortSignal.timeout(config.HEALTH_CHECK_TIMEOUT_MS);
		const checks = await untilAborted(resources.checkAll(signal), signal).catch(() => undefined);
		return checks !== undefined && Object.values(checks).every((check) => check.ok);
	};

	const rule = (max: number) => ({ max, windowS: config.RATE_LIMIT_WINDOW_S });
	const app = createApp({
		locales,
		...http,
		modules,
		logger,
		ready,
		// <feature:notifications>
		realtime,
		closing: closing.signal,
		upgradeWebSocket: runtime.upgradeWebSocket,
		// </feature>
		clientIp: (c) =>
			forwardedClient(c.req.header('x-forwarded-for'), config.TRUSTED_PROXY_HOPS) ??
			runtime.clientIp(c),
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
	server = await runtime.listen(app, config.PORT);
	lifecycle.markReady();
	logger.info({ port: server.port }, 'listening');
}
