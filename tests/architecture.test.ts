import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// A project generated for one runtime has no folder for the other.
const sources = (directory: string) =>
	(existsSync(directory) ? readdirSync(directory, { recursive: true, encoding: 'utf8' }) : [])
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
	'packages/server/src': /^(@starter\/.+|@inferdi\/inferdi|node:timers\/promises|valibot)$/,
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

	// Conventions (README, "How the code is written"). They hold because these fail when one is broken.
	const allSources = ['apps/node/src', 'apps/bun/src', ...Object.keys(allowed)].flatMap(sources);

	it('classes live in packages/lib, apart from errors', () => {
		const bad = allSources
			.filter((file) => !file.startsWith('packages/lib/src'))
			.flatMap((file) =>
				[
					...readFileSync(file, 'utf8').matchAll(
						/^(?:export )?(?:abstract )?class (\w+)\b(?! extends \w*Error\b)/gm,
					),
				].map((m) => `${file}: class ${m[1]}`),
			);
		expect(bad).toEqual([]);
	});

	it('adapters are written as `export function name(deps): Port`', () => {
		const adapters = [
			'packages/postgres/src/modules',
			'packages/redis/src',
			'packages/system/src',
			'packages/messaging/src',
			'packages/auth/src',
			'apps/node/src',
			'apps/bun/src',
		].flatMap(sources);
		const bad = adapters.flatMap((file) =>
			[
				...readFileSync(file, 'utf8').matchAll(
					/^export const (\w+) =\s*(?:async\s*)?(?:<[^>]*>)?\(/gm,
				),
			].map((m) => `${file}: ${m[1]}`),
		);
		expect(bad).toEqual([]);
	});
});
