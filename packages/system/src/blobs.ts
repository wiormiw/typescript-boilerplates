import type { BlobStore } from '@starter/core';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

/** shortcut: files on the local disk, which several instances do not share; add an S3 adapter for that. */
export function diskBlobs(directory: string): BlobStore {
	const root = resolve(directory);
	const path = (key: string) => {
		const full = resolve(root, key);
		if (!full.startsWith(root + sep)) throw new Error('blob key escapes the storage directory');
		return full;
	};
	return {
		async put(key, bytes) {
			await mkdir(dirname(path(key)), { recursive: true });
			await writeFile(path(key), bytes);
		},
		get: async (key) => new Uint8Array(await readFile(path(key))),
		delete: (key) => rm(path(key), { force: true }),
	};
}
