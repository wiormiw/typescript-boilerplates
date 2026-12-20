import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { FEATURES, RUNTIMES, type Feature, type Runtime } from './features.ts';
import { generate } from './generate.ts';

/** Written next to a generated project, so it can later be told what it was made from. */
export const MANIFEST = '.starter.json';

export interface Manifest {
	readonly template: string;
	readonly features: Feature[];
	readonly runtimes: Runtime[];
}

export interface Enabled {
	readonly added: string[];
	readonly updated: string[];
	readonly merged: string[];
	readonly conflicts: string[];
}

const exists = (path: string) => readFile(path).catch(() => undefined);

/**
 * Turns a feature or runtime on in a generated project. The template is generated twice, with the project's
 * current choices (`base`) and with the new one added (`next`); each file is then reconciled with the project's
 * copy (`ours`), so edits made since are kept:
 *   ours == base  -> nobody touched it: take `next`
 *   base == next  -> the feature does not change it: keep `ours`
 *   otherwise     -> a line-by-line three-way merge (`git merge-file`), with conflict markers where it cannot
 * shortcut: `base` is regenerated from the template as it is now, so if the template moved on since the project was
 * made, files that differ only for that reason show up as merges. Review the result with `git diff`.
 */
export async function enable(
	project: string,
	names: readonly string[],
	template?: string,
): Promise<Enabled> {
	const manifest = JSON.parse(
		(await readFile(join(project, MANIFEST), 'utf8').catch(() => {
			throw new Error(`${MANIFEST} not found: this only works in a project made by \`cli new\``);
		})) as string,
	) as Manifest;
	const source = template ?? manifest.template;
	const adding = names.filter(
		(name) =>
			!manifest.features.includes(name as Feature) && !manifest.runtimes.includes(name as Runtime),
	);
	for (const name of adding)
		if (!(name in FEATURES) && !(name in RUNTIMES)) throw new Error(`unknown feature "${name}"`);
	if (adding.length === 0) throw new Error('already enabled');

	const features = [...manifest.features, ...adding.filter((n) => n in FEATURES)] as Feature[];
	const runtimes = [...manifest.runtimes, ...adding.filter((n) => n in RUNTIMES)] as Runtime[];

	// Generated under the project's own folder name, which goes into package.json and the compose project.
	const scratch = await mkdtemp(join(tmpdir(), 'starter-enable-'));
	const [base, next] = [
		join(scratch, 'base', basename(project)),
		join(scratch, 'next', basename(project)),
	];
	const result: Enabled = { added: [], updated: [], merged: [], conflicts: [] };
	try {
		await generate(source, base, { features: manifest.features, runtimes: manifest.runtimes });
		await generate(source, next, { features, runtimes });
		for (const path of await readdir(next, { recursive: true })) {
			const [theirs, original, ours] = await Promise.all([
				exists(join(next, path)),
				exists(join(base, path)),
				exists(join(project, path)),
			]);
			if (!theirs) continue; // a directory
			const target = join(project, path);
			if (!ours) {
				await mkdir(dirname(target), { recursive: true });
				await writeFile(target, theirs);
				result.added.push(path);
			} else if (ours.equals(theirs)) {
				continue;
			} else if (original && ours.equals(original)) {
				await writeFile(target, theirs);
				result.updated.push(path);
			} else if (original?.equals(theirs)) {
				continue;
			} else {
				const merged = await merge(scratch, ours, original ?? Buffer.alloc(0), theirs);
				await writeFile(target, merged.text);
				(merged.conflicts ? result.conflicts : result.merged).push(path);
			}
		}
		await writeFile(
			join(project, MANIFEST),
			`${JSON.stringify({ template: manifest.template, features, runtimes }, null, '\t')}\n`,
		);
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
	return result;
}

async function merge(scratch: string, ours: Buffer, base: Buffer, theirs: Buffer) {
	const folder = join(scratch, 'merge');
	await mkdir(folder, { recursive: true });
	const files = { ours, base, theirs };
	for (const [name, content] of Object.entries(files)) await writeFile(join(folder, name), content);
	const run = spawnSync(
		'git',
		[
			'merge-file',
			'-p',
			'-L',
			'yours',
			'-L',
			'template before',
			'-L',
			'template now',
			'ours',
			'base',
			'theirs',
		],
		{ cwd: folder, encoding: 'utf8' },
	);
	if (run.error) throw new Error('`git` is needed to merge changes; install it and try again');
	// The exit status is the number of conflicts, or 255 when the merge itself failed.
	if (run.status === null || run.status < 0 || run.status > 200) throw new Error(run.stderr);
	return { text: run.stdout, conflicts: run.status };
}

export const hasGit = () => {
	try {
		execFileSync('git', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
};
