import { createServer } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { MAIL_API_PORT, OWNER_URL, query, until } from '../support.ts';
import { suite } from './harness.ts';

// The servers are started with MAIL_PROVIDER=resend pointing here, so this stands in for Resend.
const received: { key: string | undefined; body: any }[] = [];
const fakeResend = createServer(async (request, response) => {
	let raw = '';
	for await (const chunk of request) raw += chunk;
	received.push({ key: request.headers['idempotency-key'] as string, body: JSON.parse(raw) });
	response.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"1"}');
});
beforeAll(
	() => new Promise<void>((resolve) => fakeResend.listen(MAIL_API_PORT, '127.0.0.1', resolve)),
);
afterAll(() => void fakeResend.close());

suite('mail', ({ call, newTenant, signIn, password }) => {
	it('sends a queued mail through the worker, once, with its id as the idempotency key', async () => {
		const { email } = await newTenant();
		const [found] = await query<{ tenant_id: string }>(
			OWNER_URL,
			'select tenant_id from users where email = $1',
			[email],
		);
		const tenant_id = found!.tenant_id;
		const id = crypto.randomUUID();
		const to = `${id}@example.test`;
		await query(OWNER_URL, 'insert into jobs (tenant_id, type, payload) values ($1, $2, $3)', [
			tenant_id,
			'mail.send',
			{ id, to, subject: 'Welcome', text: 'Hello' },
		]);

		await until(() => received.some((r) => r.key === id) || undefined, 20_000);

		expect(received.filter((r) => r.key === id)).toHaveLength(1);
		expect(received.find((r) => r.key === id)!.body).toMatchObject({
			to: [to],
			subject: 'Welcome',
		});
		expect(await query(OWNER_URL, "select 1 from jobs where payload->>'id' = $1", [id])).toEqual(
			[],
		);
	}, 40_000);

	const mailTo = async (address: string) =>
		(await until(() => received.find((r) => r.body.to[0] === address), 20_000))!.body as {
			text: string;
		};

	it('signs in with a one-time code that arrives by mail, and says nothing about unknown addresses', async () => {
		const { email } = await newTenant();
		await call(undefined, 'POST', '/auth/email-otp/send-verification-otp', {
			email,
			type: 'sign-in',
		});
		const otp = /code is (\d{6})/.exec((await mailTo(email)).text)![1];

		const signedIn = await call(undefined, 'POST', '/auth/sign-in/email-otp', { email, otp });
		expect(signedIn.status).toBe(200);
		expect((await call(signedIn.headers.get('set-auth-token')!, 'GET', '/api/me')).status).toBe(
			200,
		);

		const stranger = `${crypto.randomUUID()}@example.test`;
		const asked = await call(undefined, 'POST', '/auth/email-otp/send-verification-otp', {
			email: stranger,
			type: 'sign-in',
		});
		expect(asked.status).toBe(200);
		await new Promise((resolve) => setTimeout(resolve, 600));
		expect(received.some((r) => r.body.to[0] === stranger)).toBe(false);
	}, 40_000);

	it('resets a forgotten password by mailed link', async () => {
		const { email } = await newTenant();
		await call(undefined, 'POST', '/auth/request-password-reset', {
			email,
			redirectTo: 'https://app.example.test/reset',
		});
		const link = /(https?:\/\/\S+)/.exec((await mailTo(email)).text)![1]!;
		const token = new URL(link).pathname.split('/').pop()!;

		const fresh = 'a brand new password';
		expect(
			(await call(undefined, 'POST', '/auth/reset-password', { newPassword: fresh, token })).status,
		).toBe(200);
		expect(await signIn(email, fresh)).toBeTruthy();
		expect((await call(undefined, 'POST', '/auth/sign-in/email', { email, password })).status).toBe(
			401,
		);
	}, 40_000);
});

// Same fake Resend as above: the servers of every suite share one job queue, so any of them may send the mail.
suite(
	'email verification required',
	({ call, password }) => {
		it('refuses sign-in until the mailed link is followed, then lets the account in', async () => {
			const email = `${crypto.randomUUID()}@example.test`;
			const registered = await call(undefined, 'POST', '/auth/register', {
				tenantName: 'Acme',
				email,
				password,
			});
			expect(registered.status).toBe(201);
			expect(registered.body.accessToken).toBeUndefined();

			const refused = await call(undefined, 'POST', '/auth/sign-in/email', { email, password });
			expect(refused.status).toBe(403);
			expect(refused.headers.get('set-auth-token')).toBeNull();

			const mail = await until(() => received.find((r) => r.body.to[0] === email), 20_000);
			// Without the link's `callbackURL`, which would redirect to a page of the client app.
			const link = new URL(/(https?:\/\/\S+)/.exec(mail!.body.text)![1]!);
			expect(
				(await call(undefined, 'GET', `${link.pathname}?token=${link.searchParams.get('token')}`))
					.status,
			).toBe(200);

			const allowed = await call(undefined, 'POST', '/auth/sign-in/email', { email, password });
			expect(allowed.status).toBe(200);
			expect((await call(allowed.headers.get('set-auth-token')!, 'GET', '/api/me')).status).toBe(
				200,
			);
		}, 40_000);
	},
	{ AUTH_REQUIRE_EMAIL_VERIFICATION: 'true' },
);
