import * as v from 'valibot';
import type { JobQueue, Mailer, Mail, Scope } from '../kernel/ports.ts';

export const SEND_MAIL = 'mail.send';

const MailJob = v.object({
	id: v.string(),
	to: v.pipe(v.string(), v.email()),
	subject: v.string(),
	text: v.string(),
	html: v.optional(v.string()),
});

export interface MailDeps {
	readonly mailer: Mailer;
	readonly queue: JobQueue;
	readonly newId: () => string;
}

export type MailModule = ReturnType<typeof createMailModule>;

/**
 * Mail is queued, not sent in the request: a slow or failing provider never slows or fails the caller,
 * and a crash cannot lose it. The worker sends it, and the job's id keeps a retry from sending twice.
 */
export function createMailModule({ mailer, queue, newId }: MailDeps) {
	return {
		send: (mail: Mail, scope: Scope) =>
			queue.enqueue({ type: SEND_MAIL, payload: { id: newId(), ...mail } }, scope),
		/** The job handler. */
		async deliver(payload: Record<string, unknown>): Promise<void> {
			const { id, ...mail } = v.parse(MailJob, payload);
			await mailer.send(mail, id);
		},
	};
}
