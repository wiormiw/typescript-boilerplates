import { cp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { FEATURES, RUNTIMES, type Feature, type Runtime } from './features.ts';

const SKIP = new Set(['node_modules', '.data', '.env', '.git']);
// Only a whole comment line is a marker, so prose and strings may mention one.
const OPEN = /^\s*(?:\/\/|#|<!--) <feature:([a-z|+-]+)>(?: -->)?\s*$/;
const CLOSE = /^\s*(?:\/\/|#|<!--) <\/feature>(?: -->)?\s*$/;

/**
 * Drops every `<feature:…>` block whose condition does not hold: `a+b` needs both, `a|b` either.
 * Marker lines of kept blocks stay, so the generated project can be trimmed again.
 */
export function strip(text: string, has: ReadonlySet<string>): string {
	const kept: string[] = [];
	const open: boolean[] = [];
	for (const line of text.split('\n')) {
		const condition = OPEN.exec(line)?.[1];
		if (condition) {
			const holds = condition
				.split('|')
				.some((all) => all.split('+').every((name) => has.has(name)));
			open.push(holds);
		}
		if (open.every(Boolean)) kept.push(line);
		if (CLOSE.test(line) && open.pop() === undefined) throw new Error('unbalanced </feature>');
	}
	if (open.length > 0) throw new Error('unclosed <feature>');
	return kept.join('\n');
}

export interface Selection {
	readonly features: readonly Feature[];
	readonly runtimes: readonly Runtime[];
}

/** Copies this project to `target`, keeping only what was selected. The source is not touched. */
export async function generate(
	source: string,
	target: string,
	{ features, runtimes }: Selection,
): Promise<void> {
	const from = resolve(source);
	const to = resolve(target);
	if (to === from || to.startsWith(from + sep))
		throw new Error('the target must be outside this project');
	if ((await readdir(to).catch(() => [])).length > 0) throw new Error(`${to} is not empty`);
	await cp(from, to, { recursive: true, filter: (path) => !SKIP.has(basename(path)) });

	const has = new Set<string>([...features, ...runtimes]);
	for (const [name, entry] of [...Object.entries(FEATURES), ...Object.entries(RUNTIMES)]) {
		if (!has.has(name))
			for (const path of entry.paths) await rm(join(to, path), { recursive: true, force: true });
	}
	for (const path of await readdir(to, { recursive: true })) {
		const file = join(to, path);
		// The CLI's own sources mention the markers without meaning them.
		if (relative(to, file).startsWith(`tools${sep}`) || !(await stat(file)).isFile()) continue;
		const text = await readFile(file, 'utf8');
		if (text.includes('<feature:')) await writeFile(file, strip(text, has));
	}
	await rewriteManifests(to, has);
}

async function editJson(
	path: string,
	edit: (json: Record<string, Record<string, unknown> & string>) => void,
) {
	const json = JSON.parse(await readFile(path, 'utf8'));
	edit(json);
	await writeFile(path, `${JSON.stringify(json, null, '\t')}\n`);
}

async function rewriteManifests(to: string, has: ReadonlySet<string>) {
	const name = basename(to)
		.toLowerCase()
		.replaceAll(/[^a-z0-9-]+/g, '-');
	await editJson(join(to, 'package.json'), (json) => {
		json['name'] = name as never;
		for (const runtime of Object.keys(RUNTIMES))
			if (!has.has(runtime)) delete json['scripts']![`dev:${runtime}`];
	});
	if (has.has('node') && !has.has('notifications')) {
		await editJson(join(to, 'apps/node/package.json'), (json) => {
			delete json['dependencies']!['ws'];
			delete json['devDependencies']?.['@types/ws'];
		});
	}
	// Its own compose project, so it never shares containers or data with the source.
	const compose = join(to, 'deploy/compose.yaml');
	await writeFile(
		compose,
		(await readFile(compose, 'utf8')).replace(/^name: .*$/m, `name: ${name}`),
	);
}
