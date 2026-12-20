import type { Logger } from './log.ts';

export type Phase = 'starting' | 'ready' | 'draining' | 'stopped';

export interface SignalOptions {
	shutdown: (reason: string) => Promise<void>;
	/** After this, exit whether or not shutdown finished. */
	hardExitMs: number;
	logger: Logger;
	exit?: (code: number) => void;
	on?: (signal: string, listener: (...args: unknown[]) => void) => void;
}

export interface HealthResult {
	ok: boolean;
	detail?: string;
}

/** Something the container builds that may need starting, draining, health-checking and release. */
export interface Resource extends AsyncDisposable {
	readonly name: string;
	start?(signal: AbortSignal): Promise<void>;
	drain?(signal: AbortSignal): Promise<void>;
	check?(signal: AbortSignal): Promise<HealthResult>;
}

/**
 * Where the process is in its life, and the root signal every long-running loop watches. It
 * doesn't own teardown: the container disposes what it built, in reverse. This only says when.
 */
export class Lifecycle {
	#log: Logger;
	#root = new AbortController();
	#phase: Phase = 'starting';

	constructor(logger: Logger) {
		this.#log = logger.child({ component: 'lifecycle' });
	}

	/** Aborts when `abort` is called; every long-running loop watches it. */
	get signal(): AbortSignal {
		return this.#root.signal;
	}

	phase(): Phase {
		return this.#phase;
	}

	isReady(): boolean {
		return this.#phase === 'ready';
	}

	isAlive(): boolean {
		return this.#phase !== 'stopped';
	}

	markReady(): void {
		this.#phase = 'ready';
		this.#log.info('ready');
	}

	/** Readiness fails from here; requests in flight carry on. */
	beginDraining(reason: string): void {
		if (this.#phase === 'draining' || this.#phase === 'stopped') return;
		this.#phase = 'draining';
		this.#log.info({ reason }, 'draining');
	}

	/** Tells everything still running to stop. */
	abort(reason: string): void {
		if (!this.#root.signal.aborted) this.#root.abort(new Error(`shutting down: ${reason}`));
	}

	markStopped(): void {
		this.#phase = 'stopped';
		this.#log.info('stopped');
	}

	/** Aborts on shutdown, on timeout, or on any of the given signals. */
	linkedSignal(timeoutMs: number, ...signals: (AbortSignal | undefined)[]): AbortSignal {
		return AbortSignal.any([
			this.#root.signal,
			AbortSignal.timeout(timeoutMs),
			...signals.filter((s): s is AbortSignal => s !== undefined),
		]);
	}
}

/**
 * The one place process signals are handled. The first SIGTERM or SIGINT shuts down and exits 0;
 * a second, or the hard deadline, exits 1 at once. A crash shuts down and exits 1.
 */
export function handleSignals(options: SignalOptions): void {
	const exit = options.exit ?? ((code: number) => process.exit(code));
	const on =
		options.on ??
		((signal: string, listener: (...args: unknown[]) => void) => {
			process.on(signal, listener);
		});
	const log = options.logger.child({ component: 'lifecycle' });
	let stopping = false;

	const stop = (reason: string, code: number) => {
		if (stopping) {
			log.warn({ reason }, 'second signal, exiting now');
			exit(1);
			return;
		}
		stopping = true;
		setTimeout(() => {
			log.error('shutdown exceeded its deadline, exiting');
			exit(1);
		}, options.hardExitMs).unref();
		options.shutdown(reason).then(
			() => exit(code),
			(error: unknown) => {
				log.error({ err: error }, 'shutdown failed');
				exit(1);
			},
		);
	};

	on('SIGTERM', () => stop('SIGTERM', 0));
	on('SIGINT', () => stop('SIGINT', 0));
	// A crash arrives with its error, which is logged before shutdown starts.
	on('unhandledRejection', (error) => {
		log.fatal({ err: error }, 'unhandled rejection');
		stop('unhandledRejection', 1);
	});
	on('uncaughtException', (error) => {
		log.fatal({ err: error }, 'uncaught exception');
		stop('uncaughtException', 1);
	});
}

/**
 * The resources that have started, for the two things a DI container does not do: drain them before
 * teardown, and health-check them. Releasing them is the container's job: it disposes what it built in
 * reverse, and waits for one that is still starting.
 */
export class Resources {
	#started: Resource[] = [];

	/** Starts the resource and keeps it. One that fails to start is released at once and not kept. */
	async start<R extends Resource>(resource: R, signal: AbortSignal): Promise<R> {
		signal.throwIfAborted();
		try {
			await resource.start?.(signal);
		} catch (error) {
			// A half-open connection would otherwise leak; the start failure is the error that matters.
			await Promise.resolve(resource[Symbol.asyncDispose]()).catch(() => {});
			throw error;
		}
		this.#started.push(resource);
		return resource;
	}

	/** Newest first, like teardown, and past a failure: one stuck drain must not keep the others running. */
	async drainAll(signal: AbortSignal): Promise<void> {
		const failures: unknown[] = [];
		for (const resource of this.#started.toReversed()) {
			try {
				await resource.drain?.(signal);
			} catch (error) {
				failures.push(error);
			}
		}
		if (failures.length === 1) throw failures[0];
		if (failures.length > 1) throw new AggregateError(failures, 'several could not be drained');
	}

	/** All at once. A throwing check is a failed one, with its message as the detail. */
	async checkAll(signal: AbortSignal): Promise<Record<string, HealthResult>> {
		const checked = this.#started.filter((resource) => resource.check !== undefined);
		const results = await Promise.all(
			checked.map(async (resource): Promise<HealthResult> => {
				try {
					return await resource.check!(signal);
				} catch (error) {
					return { ok: false, detail: error instanceof Error ? error.message : String(error) };
				}
			}),
		);
		return Object.fromEntries(checked.map((resource, i) => [resource.name, results[i]!]));
	}

	names(): readonly string[] {
		return this.#started.map((resource) => resource.name);
	}
}
