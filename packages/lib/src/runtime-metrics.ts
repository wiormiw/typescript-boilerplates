import { metrics } from '@opentelemetry/api';
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks';
import { LATENCY_BUCKETS_S } from './metrics.ts';

/**
 * Memory, CPU, event-loop delay and GC pauses. GC entries come from `PerformanceObserver`: Node
 * reports them, Bun (1.5) accepts the observer and reports none, so its GC panel stays empty.
 */
export function runtimeMetrics(): Disposable {
	const meter = metrics.getMeter('starter');
	const loop = monitorEventLoopDelay({ resolution: 10 });
	loop.enable();

	const pauses = meter.createHistogram('runtime.gc.duration', {
		unit: 's',
		description: 'Garbage collection pauses.',
		advice: { explicitBucketBoundaries: LATENCY_BUCKETS_S },
	});
	const gc = new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) pauses.record(entry.duration / 1000);
	});
	gc.observe({ entryTypes: ['gc'] });

	const gauge = (name: string, unit: string, read: () => number) =>
		meter.createObservableGauge(name, { unit }).addCallback((result) => result.observe(read()));
	gauge('process.memory.rss', 'By', () => process.memoryUsage.rss());
	gauge('runtime.heap.used', 'By', () => process.memoryUsage().heapUsed);
	gauge('runtime.eventloop.delay.p99', 's', () => {
		const p99 = loop.percentile(99) / 1e9;
		loop.reset();
		return p99;
	});
	meter.createObservableCounter('process.cpu.time', { unit: 's' }).addCallback((result) => {
		const { user, system } = process.cpuUsage();
		result.observe(user / 1e6, { 'cpu.mode': 'user' });
		result.observe(system / 1e6, { 'cpu.mode': 'system' });
	});

	return {
		[Symbol.dispose]() {
			gc.disconnect();
			loop.disable();
		},
	};
}
