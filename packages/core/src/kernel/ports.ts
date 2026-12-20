import type { Result } from '@starter/lib/result';
import type { DomainError } from './errors.ts';
import type { Role } from './permissions.ts';
import type { TenantId, UserId } from './types.ts';

/** What every caller has, signed in or not. */
export interface PublicContext {
	/** Aborts on the request deadline, a gone client or shutdown. */
	readonly signal?: AbortSignal | undefined;
}

export interface RequestContext extends PublicContext {
	readonly tenantId: TenantId;
	readonly userId: UserId;
	readonly role: Role;
}

/** Whose data a transaction touches. */
export interface Scope {
	readonly tenantId: TenantId;
	readonly userId?: UserId | undefined;
	readonly signal?: AbortSignal | undefined;
}

/** Commits when `work` succeeds, rolls back when it refuses or throws. Each module picks its `Tx`. */
export interface UnitOfWork<Tx> {
	run<T, E extends DomainError>(
		scope: Scope,
		work: (tx: Tx) => Promise<Result<T, E>>,
	): Promise<Result<T, E>>;
}

/** The part of a logger the core uses. pino fits without an adapter. */
export interface Logger {
	info(fields: object, message: string): void;
	warn(fields: object, message: string): void;
	error(fields: object, message: string): void;
}

export interface Instrumentation {
	readonly logger: Logger;
	/** Runs `work` inside a trace span. */
	span<T>(name: string, work: () => Promise<T>): Promise<T>;
}

/** A fact published to other modules or services. Written in the same transaction as the change. */
export interface IntegrationEvent {
	readonly type: string;
	readonly payload: Record<string, unknown>;
}

/** An integration event on its way to a consumer. `id` is what makes handling it once possible. */
export interface Message extends IntegrationEvent {
	readonly id: string;
	readonly tenantId: TenantId;
	readonly traceparent?: string | undefined;
}

export type Publish = (events: readonly IntegrationEvent[]) => Promise<void>;

export interface Job {
	readonly type: string;
	readonly payload: Record<string, unknown>;
}

export interface Broker {
	publish(message: Message): Promise<void>;
	/** `handle` may see a message more than once. */
	subscribe(consumer: string, handle: (message: Message) => Promise<void>): Promise<void>;
}

export interface Cache {
	/** A cached value, or `load`'s, shared by concurrent callers. `load` must return JSON data. */
	get<T>(namespace: string, key: string, load: () => Promise<T>): Promise<T>;
	/** Everything cached under the namespace is stale from now on, on every instance. */
	invalidate(namespace: string): Promise<void>;
}

export interface RateLimiter {
	consume(
		key: string,
		rule: { readonly max: number; readonly windowS: number },
	): Promise<{ readonly allowed: boolean; readonly retryAfterS: number }>;
}

export interface Realtime {
	/** Reaches the user's open streams on any instance. Best effort. */
	publish(userId: UserId, data: object): Promise<void>;
	subscribe(userId: UserId, listener: (data: string) => void): () => void;
}

export interface StoredResponse {
	readonly status: number;
	readonly contentType: string;
	readonly body: string;
}

export interface IdempotencyStore {
	begin(
		scope: Scope,
		key: string,
		fingerprint: string,
	): Promise<{ state: 'new' | 'busy' | 'mismatch' } | { state: 'done'; response: StoredResponse }>;
	complete(scope: Scope, key: string, response: StoredResponse): Promise<void>;
	release(scope: Scope, key: string): Promise<void>;
}

export interface Mail {
	readonly to: string;
	readonly subject: string;
	readonly text: string;
	readonly html?: string | undefined;
}

export interface Mailer {
	/** Throws unless the provider accepted the mail. `idempotencyKey` makes sending again after a failure safe. */
	send(mail: Mail, idempotencyKey: string): Promise<void>;
}

export interface JobQueue {
	/** Durable: the job survives a crash and is run by a worker, with retries. */
	enqueue(job: Job, scope: Scope): Promise<void>;
}
