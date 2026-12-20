import type { Secrets, Totp } from '@starter/core';
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from 'node:crypto';

/** Random tokens, digests, and AES-256-GCM for secrets that must be read back. */
export function secrets(encryptionKey: string): Secrets {
	const key = createHash('sha256').update(encryptionKey).digest();
	return {
		random: () => randomBytes(32).toString('base64url'),
		digest: (value) => createHash('sha256').update(value).digest('hex'),
		encrypt(plain) {
			const iv = randomBytes(12);
			const cipher = createCipheriv('aes-256-gcm', key, iv);
			const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
			return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64');
		},
		decrypt(sealed) {
			const bytes = Buffer.from(sealed, 'base64');
			const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
			decipher.setAuthTag(bytes.subarray(12, 28));
			return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(
				'utf8',
			);
		},
	};
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

const base32 = {
	encode(bytes: Uint8Array): string {
		const bits = Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join('');
		return bits
			.match(/.{1,5}/g)!
			.map((five) => BASE32[parseInt(five.padEnd(5, '0'), 2)])
			.join('');
	},
	decode(text: string): Buffer {
		const bits = Array.from(text, (c) => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('');
		return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
	},
};

/** RFC 6238 code for one time step. */
export function totpCode(secret: string, step: number): string {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(step));
	const mac = createHmac('sha1', base32.decode(secret)).update(counter).digest();
	const number = mac.readUInt32BE(mac[19]! & 0x0f) & 0x7fffffff;
	return String(number % 1_000_000).padStart(6, '0');
}

export const totp: Totp = {
	newSecret: () => base32.encode(randomBytes(20)),
	uri: (secret, account) =>
		`otpauth://totp/Starter:${encodeURIComponent(account)}?secret=${secret}&issuer=Starter`,
	match(secret, code, at) {
		const now = Math.floor(at.epochMilliseconds / STEP_MS);
		// One step either side, for a phone whose clock is a little off.
		return [now - 1, now, now + 1].find((step) => {
			const expected = Buffer.from(totpCode(secret, step));
			return expected.length === code.length && timingSafeEqual(expected, Buffer.from(code));
		});
	},
};

const TOLERANCE_S = 300;
const mac = (secret: string, at: number, body: string) =>
	createHmac('sha256', secret).update(`${at}.${body}`).digest('hex');

/** `t=<unix seconds>,v1=<hmac>`: the time is signed too, so an old delivery cannot be replayed. */
export function sign(
	secret: string,
	body: string,
	at = Math.floor(Temporal.Now.instant().epochMilliseconds / 1000),
): string {
	return `t=${at},v1=${mac(secret, at, body)}`;
}

export function verifySignature(
	secret: string,
	body: string,
	header: string | undefined,
	now = Temporal.Now.instant().epochMilliseconds / 1000,
): boolean {
	const found = header?.match(/^t=(\d+),v1=([0-9a-f]{64})$/);
	if (!found || Math.abs(now - Number(found[1])) > TOLERANCE_S) return false;
	return timingSafeEqual(Buffer.from(found[2]!), Buffer.from(mac(secret, Number(found[1]), body)));
}
