import {
	context,
	propagation,
	SpanKind,
	SpanStatusCode,
	trace,
	type Attributes,
	type Span,
} from '@opentelemetry/api';

/** Runs `work` in an active span that always ends. */
export function traced<T>(
	name: string,
	work: (span: Span) => Promise<T>,
	options: { attributes?: Attributes; kind?: SpanKind } = {},
): Promise<T> {
	return trace.getTracer('starter').startActiveSpan(name, options, async (span) => {
		try {
			return await work(span);
		} catch (error) {
			// The name only: a driver's message can carry row values, and spans leave the process.
			const type = error instanceof Error ? error.name : typeof error;
			span.setAttribute('error.type', type);
			span.setStatus({ code: SpanStatusCode.ERROR, message: type });
			throw error;
		} finally {
			span.end();
		}
	});
}

/** The active span as a W3C traceparent, so work done later joins this trace. */
export function currentTraceparent(): string | undefined {
	const carrier: Record<string, string> = {};
	propagation.inject(context.active(), carrier);
	return carrier['traceparent'];
}

/** Handles a message inside the trace of the request that published it. */
export function consumed<T>(name: string, traceparent: string | undefined, work: () => Promise<T>) {
	const parent = traceparent
		? propagation.extract(context.active(), { traceparent })
		: context.active();
	return context.with(parent, () => traced(name, work, { kind: SpanKind.CONSUMER }));
}

export { SpanKind } from '@opentelemetry/api';
