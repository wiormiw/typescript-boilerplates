import type { WebhookSender } from '@starter/core';
import { CircuitBreaker } from '@starter/lib/circuit-breaker';
import { lookup as resolve, type LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { sign } from './crypto.ts';

const PRIVATE = new BlockList();
for (const [address, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['224.0.0.0', 3],
] as const)
	PRIVATE.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
	['::', 127],
	['fc00::', 7],
	['fe80::', 10],
	['ff00::', 8],
] as const) {
	PRIVATE.addSubnet(address, prefix, 'ipv6');
}

const isPrivate = (address: string) =>
	PRIVATE.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

/**
 * Resolves like the OS does, then refuses a private address. It runs inside the connect, on the very
 * address the socket will use, so a name that answers "public" to the check and "10.0.0.1" a moment
 * later (DNS rebinding) is still refused.
 */
export const publicOnly: LookupFunction = (hostname, options, callback) =>
	resolve(hostname, { ...options, all: true }, (error, found: LookupAddress[]) => {
		if (error) return callback(error, '', 0);
		if (found.length === 0 || found.some((a) => isPrivate(a.address)))
			return callback(
				Object.assign(new Error('Must be a public address.'), { code: 'EPRIVATE' }),
				'',
				0,
			);
		if (options.all) return (callback as (e: null, all: LookupAddress[]) => void)(null, found);
		callback(null, found[0]!.address, found[0]!.family);
	});

/** One POST; resolves with the status. No redirects are followed, by design of `node:http`. */
function post(
	url: string,
	headers: Record<string, string>,
	body: string,
	signal: AbortSignal,
	pinned: boolean,
): Promise<number> {
	const send = url.startsWith('https:') ? httpsRequest : httpRequest;
	return new Promise((done, fail) => {
		const request = send(
			url,
			{ method: 'POST', headers, signal, ...(pinned && { lookup: publicOnly }) },
			(response) => {
				response.resume(); // the body is not needed; drain it so the socket is freed
				done(response.statusCode ?? 0);
			},
		);
		request.once('error', fail);
		request.end(body);
	});
}

/** Plenty of receivers, yet a tenant cannot grow this without bound by naming new hosts. */
const MAX_BREAKERS = 1000;

export interface SenderOptions {
	readonly timeoutMs: number;
	/** Plain HTTP and private addresses, for local development and tests only. */
	readonly allowPrivate: boolean;
}

/**
 * Calls a URL a tenant chose, so it must not reach inside our network (SSRF): https only, public
 * addresses only, no redirects. A receiver that keeps failing is left alone for a while.
 */
export function webhookSender({ timeoutMs, allowPrivate }: SenderOptions): WebhookSender {
	const breakers = new Map<string, CircuitBreaker>();

	async function refusal(url: string): Promise<string | undefined> {
		if (allowPrivate) return undefined;
		const { protocol, hostname } = new URL(url);
		if (protocol !== 'https:') return 'Must use https.';
		const host = hostname.replace(/^\[|\]$/g, '');
		const addresses = isIP(host)
			? [host]
			: (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
		if (addresses.length === 0) return 'The host does not resolve.';
		// This check gives the tenant a clear answer; `publicOnly` is what holds when connecting.
		return addresses.some(isPrivate) ? 'Must be a public address.' : undefined;
	}

	return {
		refusal,
		async send(url, secret, id, body) {
			const refused = await refusal(url);
			if (refused) throw new Error(refused);
			const { host } = new URL(url);
			let breaker = breakers.get(host);
			if (!breaker) {
				breaker = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 });
				breakers.set(host, breaker);
				if (breakers.size > MAX_BREAKERS) breakers.delete(breakers.keys().next().value!);
			}
			await breaker.exec(async () => {
				const headers = {
					'content-type': 'application/json',
					'content-length': String(Buffer.byteLength(body)),
					'webhook-id': id,
					'webhook-signature': sign(secret, body),
				};
				const status = await post(
					url,
					headers,
					body,
					AbortSignal.timeout(timeoutMs),
					!allowPrivate,
				);
				if (status < 200 || status > 299) throw new Error(`receiver answered ${status}`);
			});
		},
	};
}
