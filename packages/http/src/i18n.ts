// Clients branch on `code`, which never changes. `title` is for people, in their language.
// The words live in `locales/<language>.json`; the keys are fixed here.
export const TITLE_KEYS = [
	'validation',
	'unauthorized',
	'forbidden',
	'not_found',
	'conflict',
	'rate_limited',
	'body_too_large',
	'unsupported_media_type',
	'timeout',
	'internal',
] as const;

export type TitleKey = (typeof TITLE_KEYS)[number];

export interface Locales {
	/** The language to answer in: the first `Accept-Language` entry that has a catalog, else `en`. */
	localeOf(acceptLanguage: string | undefined): string;
	/** The text in that language, or in English where a translation is missing. */
	title(locale: string, key: TitleKey): string;
}

/**
 * Builds the lookup from parsed catalogs, keyed by language (`en`, `id`, `pt-br`).
 * English is the fallback, so it must be complete; other languages may be partial.
 */
export function createLocales(catalogs: Record<string, unknown>): Locales {
	const byLanguage = new Map<string, Record<string, string>>();
	for (const [language, content] of Object.entries(catalogs)) {
		if (typeof content !== 'object' || content === null || Array.isArray(content))
			throw new Error(`locale "${language}" must be a JSON object of text`);
		const entries = Object.entries(content);
		const bad = entries.find(([, text]) => typeof text !== 'string');
		if (bad) throw new Error(`locale "${language}": "${bad[0]}" must be text`);
		byLanguage.set(language.toLowerCase(), Object.fromEntries(entries) as Record<string, string>);
	}
	const english = byLanguage.get('en');
	if (!english) throw new Error('locale "en" is required: it is the fallback');
	const missing = TITLE_KEYS.filter((key) => !(key in english));
	if (missing.length > 0) throw new Error(`locale "en" lacks: ${missing.join(', ')}`);

	return {
		localeOf(acceptLanguage) {
			for (const part of acceptLanguage?.split(',') ?? []) {
				const tag = part.split(';')[0]!.trim().toLowerCase();
				if (byLanguage.has(tag)) return tag;
				const language = tag.split('-')[0]!;
				if (byLanguage.has(language)) return language;
			}
			return 'en';
		},
		title: (locale, key) => byLanguage.get(locale)?.[key] ?? english[key]!,
	};
}
