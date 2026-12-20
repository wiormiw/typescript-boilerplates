import { toJsonSchema } from '@valibot/to-json-schema';
import type { Hono } from 'hono';
import { describeRoute, openAPIRouteHandler } from 'hono-openapi';
import type { Route } from './routes.ts';
import type { AppEnv } from './types.ts';

type JsonSchema = { properties?: Record<string, object>; required?: string[] };

/**
 * What one route tells the API description, derived from the same table that serves it, so it cannot drift.
 * shortcut: responses are described by status only; give a route an `output` schema and pass it through
 * `resolver()` when a client needs response types.
 */
export function describe({ method, path, status, input, signedIn }: Route) {
	const names = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]!);
	const schema = toJsonSchema(input as never, {
		errorMode: 'ignore',
		typeMode: 'input',
	}) as JsonSchema;
	const entries = Object.entries(schema.properties ?? {}).filter(([name]) => !names.includes(name));
	const inQuery = method === 'get' || method === 'delete';
	return describeRoute({
		tags: [path.split('/').filter((part) => part && part !== 'api')[0] ?? 'root'],
		parameters: [
			...names.map((name) => ({
				name,
				in: 'path' as const,
				required: true,
				schema: { type: 'string' as const },
			})),
			...(inQuery ? entries.map(([name, s]) => ({ name, in: 'query' as const, schema: s })) : []),
		],
		...(!inQuery &&
			entries.length > 0 && {
				requestBody: {
					content: {
						'application/json': {
							schema: {
								type: 'object' as const,
								properties: Object.fromEntries(entries),
								required: (schema.required ?? []).filter((n) => !names.includes(n)),
							},
						},
					},
				},
			}),
		security: signedIn ? [{ bearer: [] }] : [],
		responses: {
			[status]: { description: 'Success' },
			default: { description: 'Problem details (application/problem+json)' },
		},
	});
}

/** The description is read from the app's routes when asked for, so it always matches what is mounted. */
export const openApiSpec = (app: Hono<AppEnv>) =>
	openAPIRouteHandler(app, {
		documentation: {
			openapi: '3.1.0',
			info: { title: 'Starter API', version: '1' },
			components: {
				securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
			},
		},
	});
