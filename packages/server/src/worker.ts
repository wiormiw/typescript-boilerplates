import type { Broker } from '@starter/core';
import type { Resource } from '@starter/lib/lifecycle';
import type { Logger } from '@starter/lib/log';
import { consumed } from '@starter/lib/tracing';
import type { WorkQueue } from '@starter/postgres';
import { setTimeout as sleep } from 'node:timers/promises';
import { SEND_MAIL, type MailModule, type Message, type Scope } from '@starter/core';
// <feature:notifications>
import type { NotificationsModule } from '@starter/core';
// </feature>
// <feature:webhooks>
import type { WebhooksModule } from '@starter/core';
// </feature>
// <feature:webhooks>
import { DELIVER } from '@starter/core';
// </feature>

export interface WorkerOptions {
	readonly queue: WorkQueue;
	readonly broker: Broker;
	/** Only the modules that handle jobs or consume events. */
	readonly modules: {
		readonly mail: MailModule;
		// <feature:notifications>
		readonly notifications: NotificationsModule;
		// </feature>
		// <feature:webhooks>
		readonly webhooks: WebhooksModule;
		// </feature>
	};
	readonly logger: Logger;
	readonly intervalMs: number;
}

const PURGE_EVERY_MS = 3600_000;

/** Consumers, the outbox relay, the job runner and the schedule. Draining lets the current tick finish. */
export function worker(options: WorkerOptions): Resource {
	const { queue, broker, logger, intervalMs } = options;
	const stopping = new AbortController();
	const loops: Promise<void>[] = [];

	const every = (name: string, ms: number, tick: () => Promise<unknown>) => {
		const run = async () => {
			while (!stopping.signal.aborted) {
				await tick().catch((err: unknown) =>
					logger.error({ err, loop: name }, 'worker tick failed'),
				);
				await sleep(ms, undefined, { signal: stopping.signal }).catch(() => {});
			}
		};
		loops.push(run());
	};

	// What each kind of job does, and who listens to events. A new one is one entry.
	const jobHandlers: Record<
		string,
		(payload: Record<string, unknown>, scope: Scope) => Promise<void>
	> = {
		[SEND_MAIL]: options.modules.mail.deliver,
		// <feature:webhooks>
		[DELIVER]: options.modules.webhooks.deliver,
		// </feature>
	};
	const consumers: Record<string, { consume(message: Message): Promise<void> }> = {
		// <feature:notifications>
		notifications: options.modules.notifications,
		// </feature>
		// <feature:webhooks>
		webhooks: options.modules.webhooks,
		// </feature>
	};

	return {
		name: 'worker',
		async start() {
			for (const [name, module] of Object.entries(consumers)) {
				await broker.subscribe(name, (message) =>
					consumed(`consume ${message.type}`, message.traceparent, () => module.consume(message)),
				);
			}
			every('outbox', intervalMs, () => queue.relay((message) => broker.publish(message)));
			every('jobs', intervalMs, async () => {
				// Together, so one slow receiver cannot hold the rest past the lease and get them run twice.
				const run = async (job: Awaited<ReturnType<typeof queue.claim>>[number]) => {
					try {
						const handle = jobHandlers[job.type];
						if (!handle) throw new Error(`no handler for job ${job.type}`);
						await handle(job.payload, job);
						await queue.done(job.id);
					} catch (error) {
						logger.warn({ err: error, job: job.type, attempts: job.attempts }, 'job failed');
						await queue.failed(job, error);
					}
				};
				await Promise.all((await queue.claim()).map(run));
			});
			every('purge', PURGE_EVERY_MS, () => queue.purge());
		},
		async drain() {
			stopping.abort();
			await Promise.all(loops);
		},
		async [Symbol.asyncDispose]() {
			stopping.abort();
			await Promise.all(loops);
		},
	};
}
