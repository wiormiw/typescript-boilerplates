import { baseEnv, bool, int, list, loadEnv, str, url } from '@starter/lib/config';
import * as v from 'valibot';

const Env = v.object({
	...baseEnv,
	/** `api` serves requests, `worker` moves queued work, `all` does both. */
	ROLE: v.optional(v.picklist(['all', 'api', 'worker']), 'all'),
	PORT: int({ min: 0, max: 65535, default: 4700 }),
	DATABASE_URL: url(),
	DATABASE_WORKER_URL: url(),
	REDIS_URL: url(),
	/** Neither this nor KAFKA_BROKERS set: events are handled inside this process. */
	AMQP_URL: v.optional(v.string()),
	/** Comma-separated `host:port` list. Use this or AMQP_URL, not both. */
	KAFKA_BROKERS: list(''),
	/** Signs session tokens and the cookies of the auth library. */
	AUTH_SECRET: str({ minLength: 32 }),
	/** Where clients reach this API; mail links and the Google redirect are built from it. */
	AUTH_BASE_URL: url('http://localhost:4700'),
	AUTH_SESSION_TTL_S: int({ min: 60, default: 604800 }),
	/** On: nobody signs in before following the link mailed to them. Turn it on once mail is real. */
	AUTH_REQUIRE_EMAIL_VERIFICATION: bool(false),
	/** Serves `/openapi.json`, `/docs` and `/auth/reference`. Off unless asked for: they map the whole API. */
	API_DOCS: bool(false),
	/** Both set turns on Google sign-in. */
	GOOGLE_CLIENT_ID: v.optional(v.string()),
	GOOGLE_CLIENT_SECRET: v.optional(v.string()),
	ENCRYPTION_KEY: str({ minLength: 32 }),
	// <feature:billing>
	PAYMENT_WEBHOOK_SECRET: str({ minLength: 32 }),
	// </feature>
	CORS_ORIGINS: list(''),
	DB_POOL_MAX: int({ min: 1, default: 10 }),
	DB_STATEMENT_TIMEOUT_MS: int({ min: 1, default: 5000 }),
	DB_LOCK_TIMEOUT_MS: int({ min: 1, default: 2000 }),
	REQUEST_TIMEOUT_MS: int({ min: 1, default: 10000 }),
	RATE_LIMIT_MAX: int({ min: 1, default: 300 }),
	AUTH_RATE_LIMIT_MAX: int({ min: 1, default: 30 }),
	/** Proxies in front of the API that append to `X-Forwarded-For`. 0 trusts nothing, so the socket address is used. */
	TRUSTED_PROXY_HOPS: int({ min: 0, default: 0 }),
	RATE_LIMIT_WINDOW_S: int({ min: 1, default: 60 }),
	CACHE_TTL_S: int({ min: 1, default: 30 }),
	/** The longest a pod may serve a cached entry after another pod changed the data, if the push is lost. */
	CACHE_MAX_STALE_S: int({ min: 1, default: 5 }),
	WORKER_INTERVAL_MS: int({ min: 10, default: 500 }),
	/** Where `<language>.json` message catalogs are read from, relative to where the process starts. */
	LOCALES_DIRECTORY: str({ default: 'locales' }),
	// <feature:files>
	FILES_DIRECTORY: str({ default: '.data/files' }),
	// </feature>
	// <feature:webhooks>
	WEBHOOK_TIMEOUT_MS: int({ min: 1, default: 5000 }),
	WEBHOOK_ALLOW_PRIVATE: bool(false),
	// </feature>
	/** `console` writes mail to the log; `resend` sends it. */
	MAIL_PROVIDER: v.optional(v.picklist(['console', 'resend']), 'console'),
	RESEND_API_KEY: v.optional(v.string()),
	MAIL_FROM: str({ default: 'Starter <onboarding@resend.dev>' }),
	RESEND_API_URL: url('https://api.resend.com'),
	MAIL_TIMEOUT_MS: int({ min: 1, default: 5000 }),
	OTEL_EXPORTER_OTLP_ENDPOINT: v.optional(v.pipe(v.string(), v.url())),
	OTEL_TRACE_SAMPLE_RATIO: v.optional(
		v.pipe(v.string(), v.toNumber(), v.minValue(0), v.maxValue(1)),
		'0.1',
	),
	HEALTH_CHECK_TIMEOUT_MS: int({ min: 1, default: 1000 }),
	STARTUP_TIMEOUT_MS: int({ min: 1, default: 10000 }),
	// Readiness fails for this long before the port closes, so a load balancer stops sending first.
	PRE_STOP_DELAY_MS: int({ min: 0, default: 3000 }),
	SHUTDOWN_TIMEOUT_MS: int({ min: 1, default: 20000 }),
});

export type Config = v.InferOutput<typeof Env>;

export function readConfig(env: Record<string, string | undefined>): Config {
	const config = loadEnv(Env, env);
	if (config.PRE_STOP_DELAY_MS + config.DRAIN_TIMEOUT_MS >= config.SHUTDOWN_TIMEOUT_MS) {
		throw new Error(
			'PRE_STOP_DELAY_MS + DRAIN_TIMEOUT_MS must be shorter than SHUTDOWN_TIMEOUT_MS',
		);
	}
	if (config.NODE_ENV === 'production') {
		// The example file's values pass the length check, and they are public.
		const secrets: Record<string, string> = {
			AUTH_SECRET: config.AUTH_SECRET,
			ENCRYPTION_KEY: config.ENCRYPTION_KEY,
			// <feature:billing>
			PAYMENT_WEBHOOK_SECRET: config.PAYMENT_WEBHOOK_SECRET,
			// </feature>
		};
		for (const [name, value] of Object.entries(secrets))
			if (value.startsWith('change-me')) throw new Error(`${name} is still the example value`);
		const base = new URL(config.AUTH_BASE_URL);
		if (base.protocol !== 'https:' || base.hostname === 'localhost')
			throw new Error(
				'AUTH_BASE_URL must be the public https address: reset and sign-in links use it',
			);
	}
	if (config.MAIL_PROVIDER === 'resend' && !config.RESEND_API_KEY) {
		throw new Error('MAIL_PROVIDER=resend needs RESEND_API_KEY');
	}
	if (config.AMQP_URL && config.KAFKA_BROKERS.length > 0) {
		throw new Error('Set AMQP_URL or KAFKA_BROKERS, not both: events go through one broker');
	}
	// <feature:webhooks>
	if (config.NODE_ENV === 'production' && config.WEBHOOK_ALLOW_PRIVATE) {
		throw new Error('WEBHOOK_ALLOW_PRIVATE is for development only');
	}
	// </feature>
	return config;
}
