import { describe, expect, it } from 'vitest';
import { forwardedClient } from '../src/client-ip.ts';

describe('forwardedClient', () => {
	it('trusts nothing without a proxy', () => {
		expect(forwardedClient('1.2.3.4', 0)).toBeUndefined();
	});
	it('takes the entry the last trusted proxy added, not what the caller wrote', () => {
		expect(forwardedClient('6.6.6.6, 1.2.3.4', 1)).toBe('1.2.3.4');
		expect(forwardedClient('6.6.6.6, 1.2.3.4, 10.0.0.1', 2)).toBe('1.2.3.4');
	});
	it('falls back when the chain is shorter than the proxies', () => {
		expect(forwardedClient('1.2.3.4', 2)).toBeUndefined();
		expect(forwardedClient(undefined, 1)).toBeUndefined();
	});
});
