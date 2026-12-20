/**
 * The caller's address behind `hops` trusted proxies: each one appends the address it saw to `X-Forwarded-For`,
 * so the real client is `hops` entries from the right. Anything further left is written by the caller and can lie.
 * Returns undefined with no trusted proxy (`hops` 0) or too short a header, so the caller falls back to the socket.
 */
export function forwardedClient(header: string | undefined, hops: number): string | undefined {
	if (hops < 1 || !header) return undefined;
	const chain = header.split(',').map((part) => part.trim());
	return chain.length >= hops ? chain[chain.length - hops] || undefined : undefined;
}
