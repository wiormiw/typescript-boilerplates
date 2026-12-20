import type { Mail, Mailer } from '@starter/core';
import type { Logger } from '@starter/lib/log';
import { traced } from '@starter/lib/tracing';

/**
 * For development: writes the mail to the log instead of sending it. The text is left out in production,
 * because it holds links and codes that must not end up in logs.
 */
export function consoleMailer(logger: Logger, { production }: { production: boolean }): Mailer {
	return {
		async send({ to, subject, text }) {
			logger.info(
				{ to, subject, ...(production ? {} : { text }) },
				'mail not sent (console mailer)',
			);
		},
	};
}

export interface ResendOptions {
	readonly apiKey: string;
	/** `Name <address@your-domain>`; the domain must be verified at Resend. */
	readonly from: string;
	readonly baseUrl: string;
	readonly timeoutMs: number;
}

/**
 * Sends through Resend's HTTP API with `fetch`, so there is no SDK to carry and it behaves the same on Node
 * and Bun. Any non-2xx throws; the job queue retries with backoff, and the idempotency key makes that safe.
 */
export function resendMailer({ apiKey, from, baseUrl, timeoutMs }: ResendOptions): Mailer {
	return {
		send: ({ to, subject, text, html }: Mail, idempotencyKey) =>
			traced('mail.send', async (span) => {
				span.setAttribute('mail.provider', 'resend');
				const response = await fetch(`${baseUrl}/emails`, {
					method: 'POST',
					headers: {
						authorization: `Bearer ${apiKey}`,
						'content-type': 'application/json',
						'idempotency-key': idempotencyKey,
					},
					body: JSON.stringify({ from, to: [to], subject, text, ...(html && { html }) }),
					redirect: 'error',
					signal: AbortSignal.timeout(timeoutMs),
				});
				if (!response.ok) {
					// The provider's reason is kept; the address and body are not.
					throw new Error(
						`resend answered ${response.status}: ${(await response.text()).slice(0, 200)}`,
					);
				}
			}),
	};
}
