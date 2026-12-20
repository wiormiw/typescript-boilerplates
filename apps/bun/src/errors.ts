import { isTransientState, sqlstateIn } from '@starter/postgres';

/** Bun.SQL reports the SQLSTATE as `errno`. */
export function isTransient(error: unknown): boolean {
	return isTransientState(sqlstateIn(error, 'errno'));
}
