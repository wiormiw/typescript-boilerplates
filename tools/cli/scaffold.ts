import { readdir, readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';

// How each field type looks in every layer. A new type is one entry.
const FIELD_TYPES = {
	text: {
		ts: 'string',
		schema: 'v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(200))',
		column: 'text',
		sql: 'text',
		samples: ["'first'", "'second'"],
	},
	int: {
		ts: 'number',
		schema: 'v.pipe(v.number(), v.integer(), v.minValue(-2147483648), v.maxValue(2147483647))',
		column: 'integer',
		sql: 'integer',
		samples: ['1', '2'],
	},
	bool: {
		ts: 'boolean',
		schema: 'v.boolean()',
		column: 'boolean',
		sql: 'boolean',
		samples: ['true', 'false'],
	},
	date: {
		ts: 'string',
		schema: 'v.pipe(v.string(), v.isoDate())',
		column: 'text',
		sql: 'text',
		samples: ["'2026-01-31'", "'2026-02-28'"],
	},
} as const;
type FieldType = keyof typeof FIELD_TYPES;

export interface Field {
	readonly name: string;
	readonly type: FieldType;
}

const RESERVED = new Set(['id', 'tenantId', 'ownerId', 'createdAt']);
const EXISTING = new Set([
	'identity',
	'todos',
	'notifications',
	'webhooks',
	'files',
	'billing',
	'flags',
	'audit',
	'kernel',
	'users',
	'tenants',
	'jobs',
	'outbox',
	'inbox',
	'members',
	'me',
]);

export function parseFields(spec: string): Field[] {
	const fields = spec.split(',').map((part) => {
		const [name = '', type = 'text'] = part.trim().split(':');
		if (!/^[a-z][a-zA-Z0-9]*$/.test(name) || RESERVED.has(name))
			throw new Error(`not a usable field name: "${name}"`);
		if (!(type in FIELD_TYPES))
			throw new Error(`unknown type "${type}" (${Object.keys(FIELD_TYPES).join(', ')})`);
		return { name, type: type as FieldType };
	});
	if (new Set(fields.map((f) => f.name)).size !== fields.length)
		throw new Error('a field is named twice');
	return fields;
}

const pluralize = (word: string) =>
	/[^aeiou]y$/.test(word)
		? `${word.slice(0, -1)}ies`
		: /(s|x|z|ch|sh)$/.test(word)
			? `${word}es`
			: `${word}s`;
const pascal = (kebab: string) =>
	kebab
		.split('-')
		.map((w) => w[0]!.toUpperCase() + w.slice(1))
		.join('');
const camel = (kebab: string) => pascal(kebab).replace(/^./, (c) => c.toLowerCase());
const snake = (name: string) =>
	name.replaceAll('-', '_').replaceAll(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export function names(singular: string, plural = pluralize(singular)) {
	for (const name of [singular, plural]) {
		if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name))
			throw new Error(`use lower-case kebab-case, not "${name}"`);
	}
	if (singular === plural || EXISTING.has(plural) || EXISTING.has(singular))
		throw new Error(`"${singular}" is already taken`);
	return {
		Name: pascal(singular),
		name: camel(singular),
		snake: snake(singular),
		Names: pascal(plural),
		names: camel(plural),
		table: snake(plural),
		path: plural,
	};
}

/** Writes a complete vertical slice and wires it in. Nothing is written unless everything can be. */
export async function scaffold(
	root: string,
	singular: string,
	fields: readonly Field[],
	plural?: string,
): Promise<string[]> {
	const n = names(singular, plural);
	const file = (path: string) => join(root, path);
	const exists = (path: string) =>
		access(file(path)).then(
			() => true,
			() => false,
		);
	if (await exists(`packages/core/src/${n.path}`)) throw new Error(`${n.path} already exists`);

	const migrations = await readdir(file('packages/postgres/migrations'));
	const next = String(Math.max(...migrations.map((m) => Number.parseInt(m, 10))) + 10).padStart(
		3,
		'0',
	);
	const lines = (render: (f: Field, t: (typeof FIELD_TYPES)[FieldType]) => string, join_ = '\n') =>
		fields.map((f) => render(f, FIELD_TYPES[f.type])).join(join_);
	const values: Record<string, string> = {
		...n,
		schemaFields: lines((f, t) => `	${f.name}: ${t.schema},`),
		tsFields: lines((f, t) => `	readonly ${f.name}: ${t.ts};`),
		columns: lines((f, t) => `	${f.name}: ${t.column}('${snake(f.name)}').notNull(),`),
		columnImports: [
			...new Set([
				'pgTable',
				'text',
				'timestamp',
				'uuid',
				...fields.map((f) => FIELD_TYPES[f.type].column),
			]),
		]
			.sort()
			.join(', '),
		selection: lines((f) => `${f.name}: table.${f.name}`, ', '),
		sqlColumns: lines((f, t) => `	"${snake(f.name)}" ${t.sql} not null,`),
		sample: `{ ${lines((f, t) => `${f.name}: ${t.samples[0]}`, ', ')} }`,
		changed: `{ ${lines((f, t) => `${f.name}: ${t.samples[1]}`, ', ')} }`,
	};
	const render = async (template: string) => {
		const text = await readFile(join(import.meta.dirname, 'templates', template), 'utf8');
		return text.replaceAll(/\{\{(\w+)\}\}/g, (_, key: string) => {
			const value = values[key];
			if (value === undefined) throw new Error(`template ${template}: unknown {{${key}}}`);
			return value;
		});
	};

	const created = new Map<string, string>([
		[`packages/core/src/${n.path}/module.ts`, await render('module.ts.tmpl')],
		[`packages/core/test/${n.path}.test.ts`, await render('module.test.ts.tmpl')],
		[`packages/postgres/src/modules/${n.path}.ts`, await render('store.ts.tmpl')],
		[`packages/http/src/modules/${n.path}.ts`, await render('http.ts.tmpl')],
		[`packages/postgres/migrations/${next}_${n.table}.sql`, await render('migration.sql.tmpl')],
		[`tests/e2e/${n.path}.test.ts`, await render('e2e.test.ts.tmpl')],
	]);

	const edited = new Map<string, string>();
	const read = async (path: string) => edited.get(path) ?? readFile(file(path), 'utf8');
	const append = async (path: string, text: string) =>
		edited.set(path, `${(await read(path)).trimEnd()}\n${text}\n`);
	const before = async (path: string, anchor: string, text: string) => {
		const source = await read(path);
		const found = new RegExp(`^([ \\t]*)// cli:${anchor}$`, 'm').exec(source);
		if (!found)
			throw new Error(`${path} has lost its "// cli:${anchor}" line; restore it and run again`);
		const added = text
			.split('\n')
			.map((line) => found[1] + line)
			.join('\n');
		edited.set(path, `${source.slice(0, found.index)}${added}\n${source.slice(found.index)}`);
	};

	const { Name, Names, names: name, path } = n;
	await append('packages/core/src/index.ts', `export * from './${path}/module.ts';`);
	await append(
		'packages/postgres/src/index.ts',
		`export { ${n.name}Store } from './modules/${path}.ts';`,
	);
	const permissions = 'packages/core/src/kernel/permissions.ts';
	await before(permissions, 'permissions', `'${path}:read',\n'${path}:write',`);
	await before(permissions, 'member-permissions', `'${path}:read',\n'${path}:write',`);
	const compose = 'packages/server/src/container.ts';
	await before(compose, 'imports', `import { create${Names}Module } from '@starter/core';`);
	await before(
		compose,
		'modules',
		`${name}: create${Names}Module({ store: pg.${n.name}Store(db), newId, instrumentation }),`,
	);
	const app = 'packages/http/src/app.ts';
	edited.set(app, `import type { ${Names}Module } from '@starter/core';\n${await read(app)}`);
	edited.set(
		app,
		(await read(app)).replace(
			'	readonly modules: {\n',
			`	readonly modules: {\n		readonly ${name}: ${Names}Module;\n`,
		),
	);
	await before(app, 'imports', `import { ${name}Routes } from './modules/${path}.ts';`);
	await before(app, 'routes', `...${name}Routes(deps.modules.${name}),`);
	if (await exists('packages/core/src/webhooks/module.ts')) {
		await before(
			'packages/core/src/webhooks/module.ts',
			'events',
			`'${path}.${n.snake}_created.v1',`,
		);
	}
	if (!(await read(app)).includes(`readonly ${name}: ${Names}Module;`))
		throw new Error(`could not wire ${Name} into ${app}`);

	for (const [target, text] of [...created, ...edited]) {
		await mkdir(dirname(file(target)), { recursive: true });
		await writeFile(file(target), text);
	}
	return [...created.keys(), ...edited.keys()];
}
