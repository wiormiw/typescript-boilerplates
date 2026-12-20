import {
	type Cache,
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
	type PasswordHasher,
	// <feature:notifications>
	type Realtime,
	// </feature>
} from '@starter/core';
import { createAuth } from '@starter/auth';
import type { Logger } from '@starter/lib/log';
import { traced } from '@starter/lib/tracing';
import * as pg from '@starter/postgres';
import { rateLimiter, type RedisClient } from '@starter/redis';
import { secrets } from '@starter/system';
// <feature:files>
import { diskBlobs } from '@starter/system';
// </feature>
import { consoleMailer, resendMailer } from '@starter/system';
// <feature:webhooks>
import { webhookSender } from '@starter/system';
// </feature>
// cli:imports
import type { Config } from './config.ts';

export interface ComposeOptions {
	readonly config: Config;
	readonly db: pg.Database;
	readonly isTransient: (error: unknown) => boolean;
	readonly redis: RedisClient;
	readonly cache: Cache;
	// <feature:notifications>
	readonly realtime: Realtime;
	// </feature>
	readonly logger: Logger;
	readonly newId: () => string;
	readonly hasher: PasswordHasher;
}

/** The composition root: the only place that knows every concrete piece. */
export function compose(options: ComposeOptions) {
	const { config, db, redis, cache, logger, newId, hasher } = options;
	// <feature:todos|billing>
	const { isTransient } = options;
	const now = () => Temporal.Now.instant();
	// </feature>
	const instrumentation: Instrumentation = { logger, span: (name, work) => traced(name, work) };
	const limiter = rateLimiter(redis, logger);
	const vault = secrets(config.ENCRYPTION_KEY);
	// <feature:webhooks>
	const sender = webhookSender({
		timeoutMs: config.WEBHOOK_TIMEOUT_MS,
		allowPrivate: config.WEBHOOK_ALLOW_PRIVATE,
	});
	// </feature>

	const mailer =
		config.MAIL_PROVIDER === 'resend'
			? resendMailer({
					apiKey: config.RESEND_API_KEY!,
					from: config.MAIL_FROM,
					baseUrl: config.RESEND_API_URL,
					timeoutMs: config.MAIL_TIMEOUT_MS,
				})
			: consoleMailer(logger, { production: config.NODE_ENV === 'production' });

	const mail = createMailModule({ mailer, queue: pg.jobQueue(db), newId });
	const identityStore = pg.identityStore(db);
	const auth = createAuth({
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
	});

	const modules = {
		mail,
		identity: createIdentityModule({
			store: identityStore,
			accounts: auth.accounts,
			newId,
			instrumentation,
		}),
		// <feature:todos>
		todos: createTodosModule({
			uow: pg.unitOfWork(db, isTransient, pg.todoTransaction),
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
			realtime: options.realtime,
			instrumentation,
		}),
		// </feature>
		// <feature:webhooks>
		webhooks: createWebhooksModule({
			store: pg.webhookStore(db),
			sender,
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
			uow: pg.unitOfWork(db, isTransient, pg.billingTransaction),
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

	return {
		modules,
		limiter,
		authenticate: auth.authenticate,
		authHandler: auth.handler,
		digest: vault.digest,
		idempotency: pg.idempotencyStore(db),
	};
}

export type Composition = ReturnType<typeof compose>;
