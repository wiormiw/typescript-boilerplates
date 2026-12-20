import * as v from 'valibot';

export const uuid = v.pipe(v.string(), v.uuid());

/** A uuid typed as one particular kind of id. */
export const id = <T extends string>() =>
	v.pipe(
		uuid,
		v.transform((value) => value as T),
	);

export const Nothing = v.strictObject({});

const count = (max: number, fallback: number) =>
	v.optional(
		v.pipe(v.string(), v.toNumber(), v.integer(), v.minValue(1), v.maxValue(max)),
		String(fallback),
	);
export const Page = v.strictObject({ page: count(100_000, 1), pageSize: count(100, 20) });
export type PageRequest = v.InferOutput<typeof Page>;
