import { Container, type SpecMap } from '@inferdi/inferdi';
import { createAuth } from '@starter/auth';
import {
	createAuditModule,
	// <feature:billing>
	createBillingModule,
	// </feature>
	// <feature:files>
	createFilesModule,
	// </feature>
	createFlagsModule,
	createIdentityModule,
	createMailModule,
	// <feature:notifications>
	createNotificationsModule,
	// </feature>
	// <feature:todos>
	createTodosModule,
	// </feature>
	// <feature:webhooks>
	createWebhooksModule,
	// </feature>
	type Instrumentation,
} from '@starter/core';
import type { Resources } from '@starter/lib/lifecycle';
import type { Logger } from '@starter/lib/log';
import { traced } from '@starter/lib/tracing';
import { kafkaBroker, memoryBroker, rabbitBroker } from '@starter/messaging';
import * as pg from '@starter/postgres';
import { hybridCache, rateLimiter } from '@starter/redis';
// <feature:notifications>
import { redisRealtime } from '@starter/redis';
// </feature>
import { consoleMailer, resendMailer, secrets } from '@starter/system';
// <feature:files>
import { diskBlobs } from '@starter/system';
// </feature>
// <feature:webhooks>
import { webhookSender } from '@starter/system';
// </feature>
// cli:imports
import type { Config } from './config.ts';
import type { RuntimeModule, RuntimeNeeds, RuntimeParts } from './runtime.ts';
import { worker } from './worker.ts';

/** What `run` has before the graph exists: settings, the log, and where resources are kept. */
export interface Platform {
	readonly config: Config;
	readonly logger: Logger;
	readonly resources: Resources;
	/** Aborts at the startup deadline; every resource starts under it. */
	readonly startup: AbortSignal;
}

/** RabbitMQ, Kafka, or none, which handles events inside this process. */
function chooseBroker(config: Config, logger: Logger) {
	if (config.AMQP_URL) return rabbitBroker(config.AMQP_URL, logger);
	if (config.KAFKA_BROKERS.length > 0) return kafkaBroker(config.KAFKA_BROKERS, logger);
	return memoryBroker();
}

/**
 * The composition root: the only place that knows every concrete piece, as one typed graph.
 *
 * Nothing is built until something asks for it, and each piece once. `container.dispose()` releases what was
 * built, newest first. A resource also joins `resources` as it starts, for what the container does not do:
 * draining before that release, and the readiness checks.
 * `config` is read from the closure rather than resolved, since it is a plain value every piece may read.
 */
export function serverContainer(
	{ config, logger, resources, startup }: Platform,
	runtime: RuntimeModule,
) {
	return (
		new Container()
			.registerValue('config', config)
			.registerValue('logger', logger)
			.use<RuntimeNeeds, SpecMap<RuntimeParts>>(runtime)

			// Resources: started on first use, under the startup deadline.
			.registerAsyncFactory(
				'database',
				async (open: RuntimeParts['openDatabase']) =>
					resources.start(open(config.DATABASE_URL, 'database'), startup),
				['openDatabase'],
			)
			.registerAsyncFactory(
				'workerDatabase',
				async (open: RuntimeParts['openDatabase']) =>
					resources.start(open(config.DATABASE_WORKER_URL, 'worker-database'), startup),
				['openDatabase'],
			)
			.registerAsyncFactory(
				'redis',
				async (open: RuntimeParts['openRedis']) => resources.start(open(config.REDIS_URL), startup),
				['openRedis'],
			)
			.registerAsyncFactory(
				'broker',
				async () => resources.start(chooseBroker(config, logger), startup),
				[],
			)

			// Shared services.
			.registerAsyncFactory(
				'cache',
				async (redis) =>
					hybridCache(redis, logger, {
						ttlS: config.CACHE_TTL_S,
						maxLocal: 1000,
						maxStaleS: config.CACHE_MAX_STALE_S,
					}),
				['redis'],
			)
			// <feature:notifications>
			.registerAsyncFactory('realtime', async (redis) => redisRealtime(redis, logger), ['redis'])
			// </feature>
			.registerAsyncFactory('limiter', async (redis) => rateLimiter(redis, logger), ['redis'])
			.registerFactory('vault', () => secrets(config.ENCRYPTION_KEY), [])
			.registerFactory(
				'instrumentation',
				(): Instrumentation => ({ logger, span: (name, work) => traced(name, work) }),
				[],
			)
			.registerAsyncFactory('idempotency', async ({ db }) => pg.idempotencyStore(db), ['database'])
			.registerAsyncFactory(
				'mail',
				async ({ db }, newId: () => string) =>
					createMailModule({
						mailer:
							config.MAIL_PROVIDER === 'resend'
								? resendMailer({
										apiKey: config.RESEND_API_KEY!,
										from: config.MAIL_FROM,
										baseUrl: config.RESEND_API_URL,
										timeoutMs: config.MAIL_TIMEOUT_MS,
									})
								: consoleMailer(logger, { production: config.NODE_ENV === 'production' }),
						queue: pg.jobQueue(db),
						newId,
					}),
				['database', 'newId'],
			)
			.registerAsyncFactory('identityStore', async ({ db }) => pg.identityStore(db), ['database'])
			.registerAsyncFactory(
				'auth',
				async ({ db }, mail, identityStore, hasher, newId: () => string) =>
					createAuth({
						db,
						secret: config.AUTH_SECRET,
						baseUrl: config.AUTH_BASE_URL,
						trustedOrigins: config.CORS_ORIGINS,
						hasher,
						newId,
						sessionTtlS: config.AUTH_SESSION_TTL_S,
						requireEmailVerification: config.AUTH_REQUIRE_EMAIL_VERIFICATION,
						docs: config.API_DOCS,
						sendMail: mail.send,
						tenantOfEmail: async (email) => (await identityStore.findByEmail(email))?.tenantId,
						google:
							config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET
								? { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET }
								: undefined,
					}),
				['database', 'mail', 'identityStore', 'hasher', 'newId'],
			)

			// The feature modules, side by side: one entry per module.
			.registerAsyncFactory(
				'modules',
				async (
					database,
					cache,
					mail,
					identityStore,
					auth,
					vault,
					instrumentation: Instrumentation,
					newId: () => string,
					// <feature:notifications>
					realtime,
					// </feature>
				) => {
					const { db } = database;
					// <feature:todos|billing>
					const now = () => Temporal.Now.instant();
					// </feature>
					return {
						mail,
						identity: createIdentityModule({
							store: identityStore,
							accounts: auth.accounts,
							newId,
							instrumentation,
						}),
						// <feature:todos>
						todos: createTodosModule({
							uow: pg.unitOfWork(db, database.isTransient, pg.todoTransaction),
							reader: pg.todoListReader(db),
							cache,
							newId,
							now,
							instrumentation,
						}),
						// </feature>
						// <feature:notifications>
						notifications: createNotificationsModule({
							store: pg.notificationStore(db),
							realtime,
							instrumentation,
						}),
						// </feature>
						// <feature:webhooks>
						webhooks: createWebhooksModule({
							store: pg.webhookStore(db),
							sender: webhookSender({
								timeoutMs: config.WEBHOOK_TIMEOUT_MS,
								allowPrivate: config.WEBHOOK_ALLOW_PRIVATE,
							}),
							secrets: vault,
							newId,
							instrumentation,
						}),
						// </feature>
						// <feature:files>
						files: createFilesModule({
							store: pg.fileStore(db),
							blobs: diskBlobs(config.FILES_DIRECTORY),
							newId,
							instrumentation,
						}),
						// </feature>
						// <feature:billing>
						billing: createBillingModule({
							uow: pg.unitOfWork(db, database.isTransient, pg.billingTransaction),
							invoices: pg.invoiceReader(db),
							newId,
							now,
							instrumentation,
						}),
						// </feature>
						flags: createFlagsModule({ store: pg.flagStore(db), cache, instrumentation }),
						audit: createAuditModule({ read: pg.auditReader(db), instrumentation }),
						// cli:modules
					};
				},
				[
					'database',
					'cache',
					'mail',
					'identityStore',
					'auth',
					'vault',
					'instrumentation',
					'newId',
					// <feature:notifications>
					'realtime',
					// </feature>
				],
			)

			// Asked for only when this process works the queue (ROLE is not `api`).
			.registerAsyncFactory(
				'worker',
				async ({ db }, broker, modules) =>
					resources.start(
						worker({
							queue: pg.workQueue(db),
							broker,
							modules,
							logger,
							intervalMs: config.WORKER_INTERVAL_MS,
						}),
						startup,
					),
				['workerDatabase', 'broker', 'modules'],
			)
	);
}

export type ServerContainer = ReturnType<typeof serverContainer>;
