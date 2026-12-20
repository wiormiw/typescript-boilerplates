import { err, type Result } from '@starter/lib/result';
import { forbidden, type DomainError, type Forbidden, type Invalid } from './errors.ts';
import { can, type Permission } from './permissions.ts';
import type { Instrumentation, PublicContext, RequestContext } from './ports.ts';

export type UseCase<Input, Output, Error extends DomainError = never, Context = RequestContext> = (
	input: Input,
	context: Context,
) => Promise<Result<Output, Error>>;

/** The Standard Schema shape, so Valibot, Zod or ArkType fit without the kernel knowing them. */
export interface Schema<Output> {
	readonly '~standard': {
		readonly validate: (value: unknown) => SchemaResult<Output> | Promise<SchemaResult<Output>>;
	};
}

type SchemaResult<Output> =
	| { readonly value: Output; readonly issues?: undefined }
	| { readonly issues: readonly SchemaIssue[] };

interface SchemaIssue {
	readonly message: string;
	readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

const toInvalid = (issues: readonly SchemaIssue[]): Invalid => {
	const entries = issues.map(({ path, message }) => ({
		field: path?.map((p) => String(typeof p === 'object' ? p.key : p)).join('.') || 'body',
		message,
	}));
	const grouped = Object.groupBy(entries, (e) => e.field);
	return {
		kind: 'invalid',
		fields: Object.fromEntries(
			Object.entries(grouped).map(([field, all = []]) => [field, all.map((e) => e.message)]),
		),
	};
};

/** Decorator: the handler behind it only ever sees checked input. */
export const validated =
	<Input, Output, Error extends DomainError, Context>(
		schema: Schema<Input>,
		next: UseCase<Input, Output, Error, Context>,
	): UseCase<unknown, Output, Error | Invalid, Context> =>
	async (input, context) => {
		const checked = await schema['~standard'].validate(input);
		return checked.issues ? err(toInvalid(checked.issues)) : next(checked.value, context);
	};

/** Decorator: refuses a role that lacks the permission, before the input is even looked at. */
export const authorized =
	<Input, Output, Error extends DomainError>(
		permission: Permission,
		next: UseCase<Input, Output, Error>,
	): UseCase<Input, Output, Error | Forbidden> =>
	async (input, context) =>
		can(context.role, permission) ? next(input, context) : err(forbidden('permission.denied'));

/** Decorator: a span and one log line for every use case, whatever its outcome. */
export const observed =
	<Input, Output, Error extends DomainError, Context extends PublicContext>(
		useCase: string,
		{ logger, span }: Instrumentation,
		next: UseCase<Input, Output, Error, Context>,
	): UseCase<Input, Output, Error, Context> =>
	(input, context) =>
		span(useCase, async () => {
			const started = performance.now();
			const fields = () => ({ useCase, ms: Math.round(performance.now() - started) });
			try {
				const result = await next(input, context);
				// The distributive `Result` hides `error` from narrowing on a generic, so read it by key.
				const refused = 'error' in result ? (result.error as DomainError).kind : undefined;
				logger.info(refused ? { ...fields(), refused } : fields(), 'use case');
				return result;
			} catch (error) {
				logger.error({ ...fields(), err: error }, 'use case failed');
				throw error;
			}
		});

/** A use case plus what a delivery mechanism needs to expose and document it. */
export type Operation<Output, Error extends DomainError, Context> = UseCase<
	unknown,
	Output,
	Error,
	Context
> & { readonly input: Schema<unknown> };

/** The pipeline for one module, in one place: observe, authorize, validate, handle. */
export const operations = (module: string, instrumentation: Instrumentation) => ({
	/** For signed-in callers with a permission. */
	guarded: <I, O, E extends DomainError>(
		name: string,
		permission: Permission,
		input: Schema<I>,
		handler: UseCase<I, O, E>,
	): Operation<O, E | Invalid | Forbidden, RequestContext> =>
		Object.assign(
			observed(
				`${module}.${name}`,
				instrumentation,
				authorized(permission, validated(input, handler)),
			),
			{ input },
		),
	/** For anonymous callers. */
	open: <I, O, E extends DomainError>(
		name: string,
		input: Schema<I>,
		handler: UseCase<I, O, E, PublicContext>,
	): Operation<O, E | Invalid, PublicContext> =>
		Object.assign(observed(`${module}.${name}`, instrumentation, validated(input, handler)), {
			input,
		}),
});
