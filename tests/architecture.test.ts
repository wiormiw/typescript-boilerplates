import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const sources = (directory: string) =>
	readdirSync(directory, { recursive: true, encoding: 'utf8' })
		.filter((file) => file.endsWith('.ts'))
		.map((file) => join(directory, file));
// Covers `from 'x'`, `import('x')` and the bare `import 'x'`.
const imports = (file: string) =>
	[...readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*'([^']+)'/g)].map(
		(m) => m[1]!,
	);

// What each layer may import, apart from its own relative files. Dependencies point inward.
const allowed: Record<string, RegExp> = {
	'packages/lib/src': /^(pino|valibot|@opentelemetry\/.+|node:(timers\/promises|perf_hooks))$/,
	'packages/core/src': /^(@starter\/lib\/(result|singleflight)|valibot)$/,
	'packages/postgres/src':
		/^(@starter\/core|@starter\/lib\/(result|retry|tracing)|drizzle-orm(\/pg-core)?)$/,
	'packages/redis/src': /^(@starter\/core|@starter\/lib\/(singleflight|tracing))$/,
	'packages/system/src': /^(@starter\/core|@starter\/lib\/(circuit-breaker|log|tracing)|node:.+)$/,
	'packages/messaging/src':
		/^(@starter\/core|@starter\/lib\/lifecycle|amqplib|@platformatic\/kafka)$/,
	'packages/http/src':
		/^(@starter\/core|@starter\/lib\/(result|metrics|tracing)|@opentelemetry\/api|hono(\/.+)?|hono-openapi|@scalar\/hono-api-reference|valibot|@valibot\/to-json-schema)$/,
	'packages/auth/src': /^(@starter\/(core|postgres)|better-auth(\/.+)?|node:async_hooks)$/,
	'packages/server/src': /^(@starter\/.+|node:timers\/promises|valibot)$/,
};

describe('architecture', () => {
	it.each(Object.entries(allowed))('%s only depends inward', (directory, pattern) => {
		const bad = sources(directory)
			.filter((file) => !file.endsWith('testing.ts'))
			.flatMap((file) =>
				imports(file)
					.filter((name) => !name.startsWith('.') && !pattern.test(name))
					.map((name) => `${file} -> ${name}`),
			);
		expect(bad).toEqual([]);
	});

	it('the domain does not know the application layer', () => {
		const bad = sources('packages/core/src').filter(
			(f) => f.includes('/domain/') && imports(f).some((i) => i.includes('application')),
		);
		expect(bad).toEqual([]);
	});
});
