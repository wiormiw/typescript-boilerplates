import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';

export const PAYMENT_SECRET = 'payment-secret-that-is-at-least-32-characters';
const DATABASE = process.env['TEST_DB'] ?? 'starter';
export const APP_URL = `postgres://app:app@127.0.0.1:4732/${DATABASE}`;
export const OWNER_URL = `postgres://postgres:owner@127.0.0.1:4732/${DATABASE}`;
export const MAIL_API_PORT = 4798;
export const ORIGIN = 'https://app.example.test';

export const RUNTIMES = [
	// <feature:node>
	['node', process.execPath, 'apps/node/src/main.ts'],
	// </feature>
	// <feature:bun>
	['bun', process.env['BUN'] ?? 'bun', 'apps/bun/src/main.ts'],
	// </feature>
] as const;

const ENV = {
	PORT: '0',
	DATABASE_URL: APP_URL,
	DATABASE_WORKER_URL: `postgres://worker:worker@127.0.0.1:4732/${DATABASE}`,
	REDIS_URL: 'redis://127.0.0.1:4779',
	// TEST_BROKER=kafka runs the whole suite on Kafka instead of RabbitMQ (needs `pnpm kafka:up`).
	...(process.env['TEST_BROKER'] === 'kafka'
		? { KAFKA_BROKERS: '127.0.0.1:4792' }
		: { AMQP_URL: 'amqp://127.0.0.1:4772' }),
	AUTH_SECRET: 'test-auth-secret-that-is-at-least-32-characters',
	ENCRYPTION_KEY: 'test-encryption-key-at-least-32-characters',
	PAYMENT_WEBHOOK_SECRET: PAYMENT_SECRET,
	CORS_ORIGINS: ORIGIN,
	API_DOCS: 'true',
	RATE_LIMIT_MAX: '2000',
	AUTH_RATE_LIMIT_MAX: '2000',
	REQUEST_TIMEOUT_MS: '1500',
	DB_LOCK_TIMEOUT_MS: '4000',
	WORKER_INTERVAL_MS: '50',
	WEBHOOK_ALLOW_PRIVATE: 'true',
	MAIL_PROVIDER: 'resend',
	RESEND_API_KEY: 'test-key',
	RESEND_API_URL: `http://127.0.0.1:${MAIL_API_PORT}`,
	FILES_DIRECTORY: '.data/test-files',
	PRE_STOP_DELAY_MS: '400',
	// Test files run side by side, each with two servers; Postgres allows 100 connections in all.
	DB_POOL_MAX: '3',
};

export async function start(
	command: string,
	entry: string,
	env: Record<string, string> = {},
): Promise<{ url: string; process: ChildProcess }> {
	const child = spawn(command, [entry], {
		env: { ...process.env, ...ENV, ...env },
		stdio: ['ignore', 'pipe', 'inherit'],
	});
	const port = await new Promise<number>((resolve, reject) => {
		child.once('exit', (code) => reject(new Error(`${command} exited with ${code}`)));
		child.stdout!.on('data', (chunk: Buffer) => {
			const found = /"port":(\d+)/.exec(chunk.toString());
			if (found) resolve(Number(found[1]));
		});
	});
	return { url: `http://127.0.0.1:${port}`, process: child };
}

export async function query<T = Record<string, unknown>>(
	url: string,
	text: string,
	values: unknown[] = [],
): Promise<T[]> {
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	try {
		return (await client.query(text, values)).rows as T[];
	} finally {
		await client.end();
	}
}

/** Stands in for a tenant's webhook receiver. */
export async function receiver() {
	const received: { headers: IncomingHttpHeaders; body: string }[] = [];
	const server = createServer((request, response) => {
		let body = '';
		request.on('data', (chunk) => (body += chunk));
		request.on('end', () => {
			received.push({ headers: request.headers, body });
			response.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return {
		received,
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
		close: () => server.close(),
	};
}

export async function until<T>(read: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> {
	const end = performance.now() + ms;
	for (;;) {
		const value = await read();
		if (value) return value;
		if (performance.now() > end) throw new Error('timed out waiting');
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}
