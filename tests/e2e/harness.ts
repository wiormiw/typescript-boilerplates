import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect } from 'vitest';
import { RUNTIMES, start } from '../support.ts';

export type Server = Awaited<ReturnType<typeof start>>;

/** What every end-to-end test gets: a running server and ways to talk to it. */
export interface Api {
	server(): Server;
	/** Starts a second server of the same runtime on the same database, Redis and broker: another pod. */
	another(): Promise<Server>;
	/** `call`, sent to a particular server. */
	callOn(target: Server): Api['call'];
	call(
		token: string | undefined,
		method: string,
		path: string,
		body?: unknown,
		headers?: Record<string, string>,
	): Promise<{ status: number; headers: Headers; body: any }>;
	/** A new tenant with its owner, already signed in. */
	newTenant(): Promise<{ email: string; token: string; tenantId: string }>;
	/** The session token a sign-in hands back in `set-auth-token`; the one a client sends as `Bearer`. */
	signIn(email: string, password?: string): Promise<string>;
	newMember(): { email: string; password: string; role: string };
	readonly password: string;
}

/** Runs `define` once per runtime, over real HTTP, Postgres, Valkey and RabbitMQ. */
/** `env` is added to the servers' environment, for a suite that needs a setting switched on. */
export function suite(
	name: string,
	define: (api: Api) => void,
	env: Record<string, string> = {},
): void {
	describe.each(RUNTIMES)(`${name} on %s`, (_runtime, command, entry) => {
		let started: Server | undefined;
		beforeAll(async () => void (started = await start(command, entry, env)), 30_000);
		const others: Server[] = [];
		afterAll(() => {
			started?.process.kill();
			for (const other of others) other.process.kill();
		});
		const server = () => started!;

		const password = 'correct horse battery';
		const callAt =
			(url: () => string): Api['call'] =>
			async (token, method, path, body, headers = {}) => {
				const response = await fetch(url() + path, {
					method,
					headers: {
						'content-type': 'application/json',
						...(token && { authorization: `Bearer ${token}` }),
						...headers,
					},
					...(body === undefined
						? {}
						: { body: typeof body === 'string' ? body : JSON.stringify(body) }),
				});
				const text = await response.text();
				const json = response.headers.get('content-type')?.includes('json');
				return {
					status: response.status,
					headers: response.headers,
					body: json && text ? JSON.parse(text) : text,
				};
			};

		const call = callAt(() => server().url);

		define({
			server,
			call,
			callOn: (target) => callAt(() => target.url),
			async another() {
				const pod = await start(command, entry, env);
				others.push(pod);
				return pod;
			},
			password,
			async signIn(email, given = password) {
				const response = await call(undefined, 'POST', '/auth/sign-in/email', {
					email,
					password: given,
				});
				expect(response.status).toBe(200);
				return response.headers.get('set-auth-token')!;
			},
			newMember: () => ({ email: `${randomUUID()}@example.test`, password, role: 'member' }),
			async newTenant() {
				const email = `${randomUUID()}@example.test`;
				const { status, body } = await call(undefined, 'POST', '/auth/register', {
					tenantName: 'Acme',
					email,
					password,
				});
				expect(status).toBe(201);
				return { email, token: body.accessToken as string, tenantId: body.tenantId as string };
			},
		});
	});
}
