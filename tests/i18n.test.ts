import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLocales, TITLE_KEYS } from '../packages/http/src/i18n.ts';
import { readCatalogs } from '../packages/system/src/index.ts';

const english = Object.fromEntries(TITLE_KEYS.map((key) => [key, `en ${key}`]));

describe('locales', () => {
	it('answers in the first language it has, ignoring region and weights', () => {
		const locales = createLocales({ en: english, id: { not_found: 'Tidak ada' }, 'pt-BR': {} });
		expect(locales.localeOf('id-ID,id;q=0.9,en;q=0.8')).toBe('id');
		expect(locales.localeOf('fr, pt-br;q=0.5')).toBe('pt-br');
		expect(locales.localeOf('fr, *;q=0.1')).toBe('en');
		expect(locales.localeOf(undefined)).toBe('en');
	});

	it('falls back to English for a key a translation lacks', () => {
		const locales = createLocales({ en: english, id: { not_found: 'Tidak ada' } });
		expect(locales.title('id', 'not_found')).toBe('Tidak ada');
		expect(locales.title('id', 'timeout')).toBe('en timeout');
		expect(locales.title('xx', 'timeout')).toBe('en timeout');
	});

	it.each([
		['no English', { id: {} }, /"en" is required/],
		['an incomplete English', { en: { timeout: 'x' } }, /"en" lacks: validation/],
		['a catalog that is not an object', { en: english, id: [] }, /"id" must be a JSON object/],
		['a value that is not text', { en: english, id: { timeout: 5 } }, /"timeout" must be text/],
	])('refuses %s at startup', (_, catalogs, message) => {
		expect(() => createLocales(catalogs)).toThrow(message);
	});

	it('reads catalogs from a directory and names a file that is broken', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'locales-'));
		try {
			await writeFile(join(directory, 'en.json'), JSON.stringify(english));
			await writeFile(join(directory, 'notes.txt'), 'ignored');
			expect(Object.keys(await readCatalogs(directory))).toEqual(['en']);
			await writeFile(join(directory, 'id.json'), '{ nope');
			await expect(readCatalogs(directory)).rejects.toThrow(/id\.json is not valid JSON/);
		} finally {
			await rm(directory, { recursive: true });
		}
		await expect(readCatalogs(directory)).rejects.toThrow(/LOCALES_DIRECTORY/);
	});

	it('keeps every shipped language complete, so a new message cannot ship half-translated', async () => {
		const shipped = await readCatalogs('locales');
		expect(() => createLocales(shipped)).not.toThrow();
		for (const [language, catalog] of Object.entries(shipped))
			expect(Object.keys(catalog as object).sort(), language).toEqual([...TITLE_KEYS].sort());
	});
});
