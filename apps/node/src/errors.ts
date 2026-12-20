import { isTransientState, sqlstateIn } from '@starter/postgres';

/** node-postgres reports the SQLSTATE as `code`. */
export function isTransient(error: unknown): boolean {
	return isTransientState(sqlstateIn(error, 'code'));
}
