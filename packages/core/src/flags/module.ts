import { err, ok } from '@starter/lib/result';
import * as v from 'valibot';
import { notFound, type NotFound } from '../kernel/errors.ts';
import type { Cache, Instrumentation, RequestContext, Scope } from '../kernel/ports.ts';
import { Nothing } from '../kernel/schemas.ts';
import { operations, type Operation, type UseCase } from '../kernel/use-case.ts';
import type { DomainError } from '../kernel/errors.ts';

/** Every flag and what it is when a tenant has not chosen. */
export const FLAG_DEFAULTS = {
	// <feature:webhooks>
	webhooks: true,
	// </feature>
	// <feature:files>
	files: true,
	// </feature>
	// <feature:billing>
	billing: true,
	// </feature>
} as const;
export type Flag = keyof typeof FLAG_DEFAULTS;
export type Flags = Record<Flag, boolean>;

export interface FlagStore {
	overrides(scope: Scope): Promise<Partial<Flags>>;
	set(flag: Flag, enabled: boolean, scope: Scope): Promise<void>;
}

export type FlagsModule = ReturnType<typeof createFlagsModule>;

export const SetFlag = v.strictObject({
	flag: v.picklist(Object.keys(FLAG_DEFAULTS) as Flag[]),
	enabled: v.boolean(),
});

export function createFlagsModule({
	store,
	cache,
	instrumentation,
}: {
	store: FlagStore;
	cache: Cache;
	instrumentation: Instrumentation;
}) {
	const { guarded } = operations('flags', instrumentation);
	const namespace = (scope: Scope) => `flags:${scope.tenantId}`;
	const all = (scope: Scope): Promise<Flags> =>
		cache.get(namespace(scope), 'all', async () => ({
			...FLAG_DEFAULTS,
			...(await store.overrides(scope)),
		}));

	const list: UseCase<object, Flags> = async (_, context) => ok(await all(context));
	const set: UseCase<v.InferOutput<typeof SetFlag>, void> = async ({ flag, enabled }, context) => {
		await store.set(flag, enabled, context);
		await cache.invalidate(namespace(context));
		return ok(undefined);
	};

	return {
		list: guarded('list', 'flags:manage', Nothing, list),
		set: guarded('set', 'flags:manage', SetFlag, set),
		/** Decorator: a tenant with the flag off sees the feature as absent. */
		gated: <O, E extends DomainError>(
			flag: Flag,
			next: Operation<O, E, RequestContext>,
		): Operation<O, E | NotFound, RequestContext> =>
			Object.assign(
				async (input: unknown, context: RequestContext) =>
					(await all(context))[flag] ? next(input, context) : err(notFound('feature')),
				{ input: next.input },
			),
	};
}
