import { isTransientState, sqlstateIn } from '@starter/postgres';

/** node-postgres reports the SQLSTATE as `code`. */
export const isTransient = (error: unknown): boolean => isTransientState(sqlstateIn(error, 'code'));
