import { isTransientState, sqlstateIn } from '@starter/postgres';

/** Bun.SQL reports the SQLSTATE as `errno`. */
export const isTransient = (error: unknown): boolean =>
	isTransientState(sqlstateIn(error, 'errno'));
