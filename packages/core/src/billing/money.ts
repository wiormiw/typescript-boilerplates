/** Value object: whole cents in a `bigint`, so no rounding error can exist, and one currency. */
export interface Money {
	readonly cents: bigint;
	readonly currency: 'USD';
}

export const usd = (cents: bigint): Money => {
	if (cents < 0n) throw new RangeError('money cannot be negative');
	return { cents, currency: 'USD' };
};

export const add = (a: Money, b: Money): Money => usd(a.cents + b.cents);

export const format = ({ cents, currency }: Money): string =>
	`${currency} ${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
