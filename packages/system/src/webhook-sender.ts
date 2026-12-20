import type { WebhookSender } from '@starter/core';
import { CircuitBreaker } from '@starter/lib/circuit-breaker';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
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
		// shortcut: the address is resolved again when connecting, so DNS rebinding remains possible; pin it or send through an egress proxy.
		return addresses.some((a) => PRIVATE.check(a, isIP(a) === 6 ? 'ipv6' : 'ipv4'))
			? 'Must be a public address.'
			: undefined;
	}

	return {
		refusal,
		async send(url, secret, id, body) {
			const refused = await refusal(url);
			if (refused) throw new Error(refused);
			const { host } = new URL(url);
			let breaker = breakers.get(host);
			if (!breaker)
				breakers.set(
					host,
					(breaker = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 })),
				);
			await breaker.exec(async () => {
				const response = await fetch(url, {
					method: 'POST',
					redirect: 'error',
					signal: AbortSignal.timeout(timeoutMs),
					headers: {
						'content-type': 'application/json',
						'webhook-id': id,
						'webhook-signature': sign(secret, body),
					},
					body,
				});
				await response.body?.cancel();
				if (!response.ok) throw new Error(`receiver answered ${response.status}`);
			});
		},
	};
}
