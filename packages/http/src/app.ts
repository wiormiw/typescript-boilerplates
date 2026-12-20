import {
	type AuditModule,
	// <feature:billing>
	type BillingModule,
	// </feature>
	// <feature:files>
	type FilesModule,
	// </feature>
	type FlagsModule,
	type IdempotencyStore,
	type IdentityModule,
	type Logger,
	// <feature:notifications>
	type NotificationsModule,
	// </feature>
	type RateLimiter,
	// <feature:notifications>
	type Realtime,
	// </feature>
	// <feature:todos>
	type TodosModule,
	// </feature>
	// <feature:webhooks>
	type WebhooksModule,
	// </feature>
} from '@starter/core';
import { Scalar } from '@scalar/hono-api-reference';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { timeout } from 'hono/timeout';
import { HTTPException } from 'hono/http-exception';
// <feature:notifications>
import type { UpgradeWebSocket } from 'hono/ws';
// </feature>
import type { Authenticate } from './auth.ts';
import type { Locales } from './i18n.ts';
import {
	idempotent,
	observe,
	rateLimit,
	signedIn,
	withLocales,
	type RateRule,
} from './middleware/index.ts';
import { authEndpoints, identityRoutes } from './modules/identity.ts';
import { platformRoutes } from './modules/platform.ts';
// <feature:todos>
import { todosRoutes } from './modules/todos.ts';
// </feature>
// <feature:notifications>
import { liveStreams, notificationRoutes } from './modules/notifications.ts';
// </feature>
// <feature:webhooks>
import { webhooksRoutes } from './modules/webhooks.ts';
// </feature>
// <feature:files>
import { fileRoutes } from './modules/files.ts';
// </feature>
// <feature:billing>
import { billingRoutes, paymentHook } from './modules/billing.ts';
// </feature>
// cli:imports
import { problem } from './reply.ts';
import { openApiSpec } from './openapi.ts';
import { mount } from './routes.ts';
import type { AppEnv } from './types.ts';

export interface HttpDeps {
	readonly modules: {
		readonly identity: IdentityModule;
		// <feature:todos>
		readonly todos: TodosModule;
		// </feature>
		// <feature:notifications>
		readonly notifications: NotificationsModule;
		// </feature>
		// <feature:webhooks>
		readonly webhooks: WebhooksModule;
		// </feature>
		// <feature:files>
		readonly files: FilesModule;
		// </feature>
		// <feature:billing>
		readonly billing: BillingModule;
		// </feature>
		readonly flags: FlagsModule;
		readonly audit: AuditModule;
	};
	readonly authenticate: Authenticate;
	/** The auth library's endpoints under `/auth`. */
	readonly authHandler: (request: Request) => Promise<Response>;
	readonly digest: (value: string) => string;
	readonly logger: Logger;
	readonly locales: Locales;
	readonly limiter: RateLimiter;
	readonly idempotency: IdempotencyStore;
	// <feature:notifications>
	readonly realtime: Realtime;
	// </feature>
	readonly ready: () => Promise<boolean>;
	// <feature:billing>
	/** True when the payment provider signed this body. */
	readonly verifyPayment: (body: string, signature: string | undefined) => boolean;
	// </feature>
	// <feature:notifications>
	/** Aborts when the process starts draining; long-lived streams close themselves on it. */
	readonly closing: AbortSignal;
	// </feature>
	// <feature:notifications>
	/** Only a runtime knows these. */
	readonly upgradeWebSocket: UpgradeWebSocket;
	// </feature>
	readonly clientIp: (c: Context) => string;
	readonly options: {
		readonly allowedOrigins: readonly string[];
		readonly requestTimeoutMs: number;
		readonly rate: RateRule;
		readonly anonymousRate: RateRule;
		/** Serve the OpenAPI document and its page. */
		readonly docs: boolean;
	};
}

const MB = 1024 * 1024;

export function createApp(deps: HttpDeps) {
	const { flags } = deps.modules;
	// <feature:webhooks|files|billing>
	const gate = flags.gated;
	// </feature>

	// The whole JSON API, one line per module. Each module's routes live in ./modules.
	const routes = [
		...identityRoutes(deps.modules.identity),
		// <feature:todos>
		...todosRoutes(deps.modules.todos),
		// </feature>
		// <feature:notifications>
		...notificationRoutes(deps.modules.notifications),
		// </feature>
		// <feature:webhooks>
		...webhooksRoutes(deps.modules.webhooks, gate),
		// </feature>
		// <feature:billing>
		...billingRoutes(deps.modules.billing, gate),
		// </feature>
		...platformRoutes(flags, deps.modules.audit),
		// cli:routes
	];

	const app = new Hono<AppEnv>();
	app.use(withLocales(deps.locales));
	app.use(observe(deps.logger, deps.options.requestTimeoutMs));
	app.use(
		secureHeaders({
			strictTransportSecurity: 'max-age=31536000',
			crossOriginResourcePolicy: 'same-origin',
		}),
	);
	// CORS runs before authentication: a browser's preflight carries no token.
	app.use(
		cors({
			origin: [...deps.options.allowedOrigins],
			exposeHeaders: ['x-request-id', 'retry-after'],
		}),
	);
	const tooLarge = (c: Context) => problem(c, 413, 'body_too_large');
	const small = bodyLimit({ maxSize: MB, onError: tooLarge });
	// <feature:files>
	app.use('/api/files', bodyLimit({ maxSize: 5 * MB, onError: tooLarge }));
	// </feature>
	app.use((c, next) => (c.req.path === '/api/files' ? next() : small(c, next)));

	app.get('/health/live', (c) => c.text('ok'));
	app.get('/health/ready', async (c) =>
		(await deps.ready()) ? c.text('ok') : c.text('unavailable', 503),
	);

	// <feature:notifications>
	// Registered before the deadline, which only fits short requests.
	liveStreams(app, deps);
	// </feature>

	app.use(
		timeout(
			deps.options.requestTimeoutMs,
			(c) => new HTTPException(504, { res: problem(c, 504, 'timeout') }),
		),
	);
	app.use(
		'/auth/*',
		rateLimit(deps.limiter, deps.options.anonymousRate, (c) => `ip:${deps.clientIp(c)}`),
	);
	app.use('/api/*', signedIn(deps.authenticate));
	app.use(
		'/api/*',
		rateLimit(deps.limiter, deps.options.rate, (c) => `user:${c.var.context.userId}`),
	);
	app.use('/api/*', idempotent(deps.idempotency));

	mount(app, routes);
	authEndpoints(app, { handler: deps.authHandler, limiter: deps.limiter, digest: deps.digest });
	if (deps.options.docs) {
		// shortcut: the page loads its script from a CDN; self-host it if the docs are served where that is not allowed.
		app.get('/openapi.json', openApiSpec(app));
		app.get('/docs', Scalar({ url: '/openapi.json' }));
	}
	// <feature:files>
	fileRoutes(app, deps.modules.files, gate);
	// </feature>
	// <feature:billing>
	paymentHook(app, deps.modules.billing, deps.verifyPayment);
	// </feature>

	app.notFound((c) => problem(c, 404, 'not_found', 'route.not_found'));
	app.onError((error, c) => {
		if (error instanceof HTTPException) return error.getResponse();
		if (c.var.signal?.aborted && error === c.var.signal.reason) return problem(c, 504, 'timeout');
		deps.logger.error(
			{ err: error, requestId: c.var.requestId, path: c.req.path },
			'request failed',
		);
		return problem(c, 500, 'internal');
	});
	return app;
}
