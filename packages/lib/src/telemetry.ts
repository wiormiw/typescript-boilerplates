import type { Logger as OtelLogger } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace';

export interface TelemetryOptions {
	readonly serviceName: string;
	readonly environment: string;
	/** OTLP/HTTP collector, such as `http://127.0.0.1:4718`. Unset turns telemetry off. */
	readonly endpoint: string | undefined;
	readonly sampleRatio: number;
	readonly metricIntervalMs: number;
}

export interface Telemetry extends AsyncDisposable {
	/** Hand it to `createLogger`, so log lines are exported with their trace ids. */
	readonly logger: OtelLogger | undefined;
}

const FLUSH_TIMEOUT_MS = 3000;

/** Traces, metrics and logs over OTLP. Create it first and dispose it last. */
export function startTelemetry(options: TelemetryOptions): Telemetry {
	const { endpoint } = options;
	if (!endpoint) return { logger: undefined, [Symbol.asyncDispose]: async () => {} };
	const resource = resourceFromAttributes({
		'service.name': options.serviceName,
		'deployment.environment.name': options.environment,
	});
	const url = (signal: string) => ({ url: `${endpoint.replace(/\/+$/, '')}/v1/${signal}` });
	const sdk = new NodeSDK({
		resource,
		traceExporter: new OTLPTraceExporter(url('traces')),
		metricReaders: [
			new PeriodicExportingMetricReader({
				exporter: new OTLPMetricExporter(url('metrics')),
				exportIntervalMillis: options.metricIntervalMs,
			}),
		],
		contextManager: new AsyncLocalStorageContextManager(),
		sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(options.sampleRatio) }),
	});
	sdk.start();
	const logs = new LoggerProvider({
		resource,
		processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter(url('logs')) })],
	});
	return {
		logger: logs.getLogger(options.serviceName),
		// Bounded: a dead collector must not hold up the exit.
		async [Symbol.asyncDispose]() {
			let timer: NodeJS.Timeout | undefined;
			await Promise.race([
				Promise.allSettled([logs.shutdown(), sdk.shutdown()]),
				new Promise((resolve) => (timer = setTimeout(resolve, FLUSH_TIMEOUT_MS))),
			]);
			clearTimeout(timer);
		},
	};
}
