import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { totpCode } from '../../packages/system/src/crypto.ts';
import { OWNER_URL, query } from '../support.ts';
import { suite } from './harness.ts';

const cookiesOf = (headers: Headers) =>
	headers
		.getSetCookie()
		.map((cookie) => cookie.split(';')[0])
		.join('; ');
const secretOf = (totpURI: string) => new URL(totpURI).searchParams.get('secret')!;
const stepNow = () => Math.floor(Temporal.Now.instant().epochMilliseconds / 30_000);

suite('identity', ({ call, newTenant, newMember, signIn, password }) => {
	it('registers, signs in, and refuses a second account on the same email', async () => {
		const { email, token } = await newTenant();
		expect((await call(token, 'GET', '/api/me')).body).toMatchObject({
			email,
			role: 'owner',
			twoFactorEnabled: false,
		});
		expect(await signIn(email.toUpperCase())).toBeTruthy();
		expect(
			(await call(undefined, 'POST', '/auth/register', { tenantName: 'B', email, password }))
				.status,
		).toBe(409);
		expect(
			(await call(undefined, 'POST', '/auth/sign-in/email', { email, password: 'wrong password' }))
				.status,
		).toBe(401);
		expect((await call(undefined, 'GET', '/api/me')).status).toBe(401);
	});

	it('keeps the library sign-up closed: an account needs a tenant, and only our code gives one', async () => {
		const email = `${randomUUID()}@example.test`;
		const response = await call(undefined, 'POST', '/auth/sign-up/email', {
			email,
			password,
			name: 'Mallory',
		});
		expect(response.status).toBe(403);
		expect(await query(OWNER_URL, 'select 1 from users where email = $1', [email])).toEqual([]);
	});

	it('ends a session on sign-out', async () => {
		const { token } = await newTenant();
		expect((await call(token, 'GET', '/api/me')).status).toBe(200);
		expect((await call(token, 'POST', '/auth/sign-out', {})).status).toBe(200);
		expect((await call(token, 'GET', '/api/me')).status).toBe(401);
	});

	it('asks for a second factor after the password, and a half-finished sign-in opens nothing', async () => {
		const { email, token } = await newTenant();
		const enabled = await call(token, 'POST', '/auth/two-factor/enable', { password });
		expect(enabled.body.backupCodes).toHaveLength(10);
		const secret = secretOf(enabled.body.totpURI);
		const confirmed = await call(token, 'POST', '/auth/two-factor/verify-totp', {
			code: totpCode(secret, stepNow()),
		});
		expect(confirmed.status).toBe(200);
		// Turning 2FA on replaces the session: the old token stops working and a new one comes back.
		expect((await call(token, 'GET', '/api/me')).status).toBe(401);
		const renewed = confirmed.headers.get('set-auth-token')!;
		expect((await call(renewed, 'GET', '/api/me')).body.twoFactorEnabled).toBe(true);

		const first = await call(undefined, 'POST', '/auth/sign-in/email', { email, password });
		expect(first.body.twoFactorRedirect).toBe(true);
		// The response still carries a token header, but for a session that was ended in the same breath.
		const pending = first.headers.get('set-auth-token');
		if (pending) expect((await call(pending, 'GET', '/api/me')).status).toBe(401);

		// The second step is bound to a cookie from the first, so a code alone is not enough.
		expect(
			(
				await call(undefined, 'POST', '/auth/two-factor/verify-totp', {
					code: totpCode(secret, stepNow()),
				})
			).status,
		).toBe(401);
		const second = await call(
			undefined,
			'POST',
			'/auth/two-factor/verify-totp',
			{ code: totpCode(secret, stepNow()) },
			{ cookie: cookiesOf(first.headers) },
		);
		expect(second.status).toBe(200);
		expect((await call(second.headers.get('set-auth-token')!, 'GET', '/api/me')).status).toBe(200);
	});

	it('takes a backup code once when the phone is lost', async () => {
		const { email, token } = await newTenant();
		const enabled = await call(token, 'POST', '/auth/two-factor/enable', { password });
		const secret = secretOf(enabled.body.totpURI);
		await call(token, 'POST', '/auth/two-factor/verify-totp', {
			code: totpCode(secret, stepNow()),
		});
		const [code] = enabled.body.backupCodes as string[];

		const attempt = async () => {
			const start = await call(undefined, 'POST', '/auth/sign-in/email', { email, password });
			return call(
				undefined,
				'POST',
				'/auth/two-factor/verify-backup-code',
				{ code },
				{ cookie: cookiesOf(start.headers) },
			);
		};
		const used = await attempt();
		expect(used.status).toBe(200);
		expect((await call(used.headers.get('set-auth-token')!, 'GET', '/api/me')).status).toBe(200);
		expect((await attempt()).status).not.toBe(200);
	});

	it('gives a member less than an owner, without leaving a session behind', async () => {
		const owner = await newTenant();
		const added = newMember();
		const response = await call(owner.token, 'POST', '/api/members', added);
		expect(response.status).toBe(201);
		expect(
			await query(OWNER_URL, 'select 1 from session where user_id = $1', [response.body.id]),
		).toEqual([]);

		const member = await signIn(added.email, added.password);
		expect((await call(member, 'GET', '/api/me')).body.role).toBe('member');
		expect((await call(member, 'GET', '/api/audit')).status).toBe(403);
		expect((await call(member, 'POST', '/api/members', newMember())).status).toBe(403);
	});

	it('locks out password guessing', async () => {
		const email = `${randomUUID()}@example.test`;
		let last;
		for (let i = 0; i < 11; i++)
			last = await call(undefined, 'POST', '/auth/sign-in/email', { email, password: 'guess' });
		expect(last!.status).toBe(429);
		expect(Number(last!.headers.get('retry-after'))).toBeGreaterThan(0);
	});

	it('caps how often one address can be mailed a reset link or a code', async () => {
		const email = `${randomUUID()}@example.test`;
		const asks = ['/auth/request-password-reset', '/auth/email-otp/send-verification-otp'];
		for (const path of asks) {
			let last;
			for (let i = 0; i < 6; i++)
				last = await call(undefined, 'POST', path, {
					email,
					type: 'sign-in',
					redirectTo: 'https://app.example.test',
				});
			expect(last!.status).toBe(429);
		}
	});

	it('refuses a form body, which would slip past the per-email throttle', async () => {
		const sent = await call(
			undefined,
			'POST',
			'/auth/sign-in/email',
			'email=a%40b.test&password=x',
			{
				'content-type': 'application/x-www-form-urlencoded',
			},
		);
		expect(sent.status).toBe(415);
	});
});
