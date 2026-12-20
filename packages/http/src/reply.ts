import type { DomainError } from '@starter/core';
import type { Result } from '@starter/lib/result';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Locales, TitleKey } from './i18n.ts';

export function problem(
	c: Context,
	status: ContentfulStatusCode,
	key: TitleKey,
	code: string = key,
	extra?: object,
): Response {
	const { localeOf, title } = c.get('locales') as Locales;
	const body = {
		status,
		code,
		title: title(localeOf(c.req.header('accept-language')), key),
		requestId: c.get('requestId'),
		...extra,
	};
	return c.body(JSON.stringify(body), status, { 'content-type': 'application/problem+json' });
}

/** The one place a domain outcome becomes HTTP. A new error kind fails to compile until it is here. */
function refuse(c: Context, error: DomainError): Response {
	switch (error.kind) {
		case 'invalid':
			return problem(c, 400, 'validation', 'validation', { errors: error.fields });
		case 'unauthorized':
			return problem(c, 401, 'unauthorized', error.code);
		case 'forbidden':
			return problem(c, 403, 'forbidden', error.code);
		case 'not_found':
			return problem(c, 404, 'not_found', `${error.resource}.not_found`);
		case 'conflict':
			return problem(c, 409, 'conflict', error.code);
		case 'rate_limited':
			c.header('retry-after', String(error.retryAfterS));
			return problem(c, 429, 'rate_limited');
		default:
			return error satisfies never;
	}
}

// `bigint` has no JSON form; it travels as a string.
const json = (value: unknown) =>
	JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v));

export function reply(
	c: Context,
	result: Result<unknown, DomainError>,
	status: 200 | 201 = 200,
): Response {
	if ('error' in result) return refuse(c, result.error as DomainError);
	return result.value === undefined
		? c.body(null, 204)
		: c.body(json(result.value), status, { 'content-type': 'application/json' });
}
