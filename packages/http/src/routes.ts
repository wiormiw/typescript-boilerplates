import type { DomainError, Operation, PublicContext, RequestContext, Schema } from '@starter/core';
import type { Context, Hono } from 'hono';
import { describe } from './openapi.ts';
import { reply } from './reply.ts';
import type { AppEnv } from './types.ts';

export interface Route {
	readonly method: 'get' | 'post' | 'put' | 'delete';
	readonly path: string;
	readonly status: 200 | 201;
	readonly input: Schema<unknown>;
	readonly signedIn: boolean;
	readonly handle: (c: Context<AppEnv>, input: unknown) => Promise<Response>;
}

type Method = Route['method'];
type Options = { status?: 201 };

/** A signed-in route: one line says where a use case lives. */
export const route = <O, E extends DomainError>(
	method: Method,
	path: string,
	operation: Operation<O, E, RequestContext>,
	{ status }: Options = {},
): Route => ({
	method,
	path,
	status: status ?? 200,
	input: operation.input,
	signedIn: true,
	handle: async (c, input) => reply(c, await operation(input, c.var.context), status),
});

/** An anonymous route. */
export const publicRoute = <O, E extends DomainError>(
	method: Method,
	path: string,
	operation: Operation<O, E, PublicContext>,
	{ status }: Options = {},
): Route => ({
	method,
	path,
	status: status ?? 200,
	input: operation.input,
	signedIn: false,
	handle: async (c, input) => reply(c, await operation(input, { signal: c.var.signal }), status),
});

// Unreadable or non-object JSON becomes {}, which validation refuses field by field.
const body = async (c: Context): Promise<object> => {
	const json: unknown = await c.req.json().catch(() => null);
	return typeof json === 'object' && json !== null && !Array.isArray(json) ? json : {};
};

export function mount(app: Hono<AppEnv>, routes: readonly Route[]): void {
	for (const route of routes) {
		const { method, path, handle } = route;
		app.on(method.toUpperCase(), path, describe(route), async (c) => {
			const sent = method === 'get' || method === 'delete' ? c.req.query() : await body(c);
			// Path parameters come last, so a body can never override what the URL names.
			return handle(c, { ...sent, ...c.req.param() });
		});
	}
}
