import { err, ok } from '@starter/lib/result';
import * as v from 'valibot';
import { invalid, notFound, type Invalid, type NotFound } from '../kernel/errors.ts';
import type { Instrumentation, Job, Message, Scope } from '../kernel/ports.ts';
import { Nothing, uuid } from '../kernel/schemas.ts';
import { operations, type UseCase } from '../kernel/use-case.ts';

export const EVENT_TYPES = [
	// <feature:todos>
	'todos.list_completed.v1',
	// </feature>
	// <feature:billing>
	'billing.invoice_paid.v1',
	// </feature>
	// cli:events
] as const;

export interface Endpoint {
	readonly id: string;
	readonly url: string;
	/** Encrypted signing secret. */
	readonly secret: string;
	readonly eventTypes: readonly string[];
}

export interface WebhookStore {
	add(endpoint: Endpoint, scope: Scope): Promise<void>;
	list(scope: Scope): Promise<Endpoint[]>;
	find(id: string, scope: Scope): Promise<Endpoint | undefined>;
	remove(id: string, scope: Scope): Promise<boolean>;
	/** Queues one job per subscribed endpoint, unless this message was already handled. */
	enqueueOnce(
		messageId: string,
		type: string,
		scope: Scope,
		job: (endpoint: Endpoint) => Job,
	): Promise<void>;
}

export interface WebhookSender {
	/** Why the URL may not be called, or undefined when it may. */
	refusal(url: string): Promise<string | undefined>;
	/** Throws unless the receiver answers 2xx. */
	send(url: string, secret: string, id: string, body: string): Promise<void>;
}

export interface WebhooksDeps {
	readonly store: WebhookStore;
	readonly sender: WebhookSender;
	readonly secrets: {
		random(): string;
		encrypt(plain: string): string;
		decrypt(sealed: string): string;
	};
	readonly newId: () => string;
	readonly instrumentation: Instrumentation;
}

export type WebhooksModule = ReturnType<typeof createWebhooksModule>;

export const DELIVER = 'webhooks.deliver';
export const CreateEndpoint = v.strictObject({
	url: v.pipe(v.string(), v.url(), v.maxLength(2000)),
	eventTypes: v.pipe(v.array(v.picklist(EVENT_TYPES)), v.minLength(1)),
});
export const DeleteEndpoint = v.strictObject({ endpointId: uuid });

export function createWebhooksModule({
	store,
	sender,
	secrets,
	newId,
	instrumentation,
}: WebhooksDeps) {
	const { guarded } = operations('webhooks', instrumentation);

	const create: UseCase<
		v.InferOutput<typeof CreateEndpoint>,
		{ id: string; secret: string },
		Invalid
	> = async (input, context) => {
		const refusal = await sender.refusal(input.url);
		if (refusal) return err(invalid('url', refusal));
		const id = newId();
		const secret = secrets.random();
		await store.add({ id, ...input, secret: secrets.encrypt(secret) }, context);
		// Shown once. Only the encrypted form is kept.
		return ok({ id, secret });
	};

	const list: UseCase<object, Omit<Endpoint, 'secret'>[]> = async (_, context) =>
		ok((await store.list(context)).map(({ secret: _secret, ...endpoint }) => endpoint));

	const remove: UseCase<v.InferOutput<typeof DeleteEndpoint>, void, NotFound> = async (
		input,
		context,
	) =>
		(await store.remove(input.endpointId, context))
			? ok(undefined)
			: err(notFound('webhook_endpoint'));

	return {
		create: guarded('create', 'webhooks:manage', CreateEndpoint, create),
		list: guarded('list', 'webhooks:manage', Nothing, list),
		remove: guarded('remove', 'webhooks:manage', DeleteEndpoint, remove),
		consume: (message: Message) =>
			store.enqueueOnce(message.id, message.type, { tenantId: message.tenantId }, (endpoint) => ({
				type: DELIVER,
				payload: {
					endpointId: endpoint.id,
					messageId: message.id,
					body: JSON.stringify({ id: message.id, type: message.type, data: message.payload }),
				},
			})),
		/** The job handler. A throw makes the queue retry with backoff. */
		async deliver(payload: Record<string, unknown>, scope: Scope): Promise<void> {
			const endpoint = await store.find(String(payload['endpointId']), scope);
			if (!endpoint) return;
			await sender.send(
				endpoint.url,
				secrets.decrypt(endpoint.secret),
				String(payload['messageId']),
				String(payload['body']),
			);
		},
	};
}
