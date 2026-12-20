import { describe, expect, it } from 'vitest';
import { secrets, sign, totp, totpCode, verifySignature } from '../packages/system/src/index.ts';
// <feature:webhooks>
import { webhookSender } from '../packages/system/src/index.ts';
// </feature>

describe('totp', () => {
	// RFC 6238 appendix B, SHA-1, the last six digits. The secret is "12345678901234567890".
	const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
	it.each([
		[59, '287082'],
		[1111111109, '081804'],
		[2000000000, '279037'],
	])('at %i s is %s', (seconds, code) => {
		expect(totpCode(secret, Math.floor(seconds / 30))).toBe(code);
		expect(
			totp.match(secret, code, Temporal.Instant.fromEpochMilliseconds(seconds * 1000)),
		).toBeDefined();
	});
});

describe('secrets', () => {
	it('decrypts its own output and refuses a tampered one', () => {
		const vault = secrets('k'.repeat(32));
		const sealed = vault.encrypt('s3cret');
		expect(vault.decrypt(sealed)).toBe('s3cret');
		const bytes = Buffer.from(sealed, 'base64');
		bytes[bytes.length - 1]! ^= 1;
		expect(() => vault.decrypt(bytes.toString('base64'))).toThrow();
	});
});

describe('webhook signatures', () => {
	it('accepts a fresh one and refuses a changed body or an old one', () => {
		const header = sign('s', 'body', 1000);
		expect(verifySignature('s', 'body', header, 1000)).toBe(true);
		expect(verifySignature('s', 'other', header, 1000)).toBe(false);
		expect(verifySignature('s', 'body', header, 2000)).toBe(false);
	});
});

// <feature:webhooks>
describe('SSRF guard', () => {
	const { refusal } = webhookSender({ timeoutMs: 100, allowPrivate: false });
	it.each([
		'http://example.com',
		'https://127.0.0.1',
		'https://10.1.2.3',
		'https://169.254.169.254/latest/meta-data',
		'https://[::1]',
		'https://[::ffff:127.0.0.1]',
		'https://localhost',
	])('refuses %s', async (url) => expect(await refusal(url)).toBeDefined());
	it('allows a public address', async () =>
		expect(await refusal('https://93.184.215.14')).toBeUndefined());
});
// </feature>
