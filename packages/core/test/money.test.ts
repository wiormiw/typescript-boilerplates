import { describe, expect, it } from 'vitest';
import { add, format, usd } from '../src/billing/money.ts';

describe('money', () => {
	it('adds exactly and prints cents', () => {
		expect(format(add(usd(10n), usd(20n)))).toBe('USD 0.30');
		expect(format(usd(1905n))).toBe('USD 19.05');
	});
	it('cannot be negative', () => expect(() => usd(-1n)).toThrow(RangeError));
});
