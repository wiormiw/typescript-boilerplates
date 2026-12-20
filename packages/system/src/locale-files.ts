import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

/** Reads every `<language>.json` in a directory. Whether they are right is `createLocales`' business. */
export async function readCatalogs(directory: string): Promise<Record<string, unknown>> {
	const names = await readdir(directory).catch((cause: unknown) => {
		throw new Error(`cannot read locales from "${directory}" (set LOCALES_DIRECTORY)`, { cause });
	});
	const entries = await Promise.all(
		names
			.filter((name) => name.endsWith('.json'))
			.sort()
			.map(async (name) => {
				const path = join(directory, name);
				try {
					return [
						basename(name, '.json'),
						JSON.parse(await readFile(path, 'utf8')) as unknown,
					] as const;
				} catch (cause) {
					throw new Error(`${path} is not valid JSON`, { cause });
				}
			}),
	);
	return Object.fromEntries(entries);
}
