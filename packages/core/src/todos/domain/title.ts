import { err, ok, type Result } from '@starter/lib/result';
import { invalid, type Invalid } from '../../kernel/errors.ts';
import type { Brand } from '../../kernel/types.ts';

/** Value object: holding a `Title` proves it is trimmed and within length. */
export type Title = Brand<string, 'Title'>;

export const TITLE_MAX = 200;

export function parseTitle(raw: string): Result<Title, Invalid> {
	const text = raw.trim();
	return text.length === 0 || text.length > TITLE_MAX
		? err(invalid('title', `Must be 1-${TITLE_MAX} characters.`))
		: ok(text as Title);
}
