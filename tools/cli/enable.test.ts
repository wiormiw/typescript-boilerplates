import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enable, MANIFEST } from './enable.ts';
import { generate } from './generate.ts';

const root = join(import.meta.dirname, '../..');
let scratch: string;
beforeAll(async () => void (scratch = await mkdtemp(join(tmpdir(), 'starter-enable-test-'))));
afterAll(() => rm(scratch, { recursive: true, force: true }));

/** A project as `cli new` makes it, in its own folder (the name goes into package.json). */
async function project(name: string, features: Parameters<typeof generate>[2]['features']) {
	const dir = join(scratch, name);
	const selection = { features, runtimes: ['node' as const] };
	await generate(root, dir, selection);
	await writeFile(join(dir, MANIFEST), JSON.stringify({ template: root, ...selection }));
	return dir;
}

async function tree(dir: string) {
	const files: Record<string, string> = {};
	for (const path of await readdir(dir, { recursive: true })) {
		const text = await readFile(join(dir, path), 'utf8').catch(() => undefined);
		if (text !== undefined && path !== MANIFEST) files[path] = text;
	}
	return files;
}

// A generated project has left things out, so it cannot play the template. These run in the full template.
describe.skipIf(!existsSync(join(root, 'packages/core/src/webhooks')))('cli enable', () => {
	it('adds a left-out feature so the project equals one made with it from the start', async () => {
		const later = await project('later', []);
		const done = await enable(later, ['webhooks']);
		expect(done.conflicts).toEqual([]);
		expect(done.added).toContain('packages/system/src/webhook-sender.ts');

		const direct = await project('direct', ['webhooks']);
		// Same folder name matters for package.json; compare everything but the name line.
		const strip = (files: Record<string, string>) =>
			Object.fromEntries(
				Object.entries(files).map(([path, text]) => [
					path,
					text.replaceAll(/\b(later|direct)\b/g, 'x'),
				]),
			);
		expect(strip(await tree(later))).toEqual(strip(await tree(direct)));
	}, 120_000);

	it('keeps an edit of yours in a file the feature also changes', async () => {
		const dir = await project('edited', []);
		const config = join(dir, 'packages/server/src/config.ts');
		const text = await readFile(config, 'utf8');
		await writeFile(
			config,
			text.replace(
				'CACHE_TTL_S: int({ min: 1, default: 30 })',
				'CACHE_TTL_S: int({ min: 1, default: 99 })',
			),
		);

		const done = await enable(dir, ['webhooks']);

		const merged = await readFile(config, 'utf8');
		expect(done.merged).toContain('packages/server/src/config.ts');
		expect(merged).toContain('default: 99'); // yours
		expect(merged).toContain('WEBHOOK_TIMEOUT_MS'); // the feature's
	}, 120_000);

	it('says so where it cannot decide, and leaves markers to resolve', async () => {
		const dir = await project('clash', []);
		const index = join(dir, 'packages/system/src/index.ts');
		const text = await readFile(index, 'utf8');
		await writeFile(
			index,
			text.replace("export * from './mailer.ts';", "export * from './my-mailer.ts';"),
		);

		const done = await enable(dir, ['webhooks']);

		expect(done.conflicts).toContain('packages/system/src/index.ts');
		expect(await readFile(index, 'utf8')).toContain('<<<<<<<');
	}, 120_000);

	it('refuses what is already on, and what does not exist', async () => {
		const dir = await project('twice', ['files']);
		await expect(enable(dir, ['files'])).rejects.toThrow('already enabled');
		await expect(enable(dir, ['nonsense'])).rejects.toThrow('unknown');
	}, 120_000);
});
