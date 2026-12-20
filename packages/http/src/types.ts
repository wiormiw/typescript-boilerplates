import type { RequestContext } from '@starter/core';
import type { Locales } from './i18n.ts';

export type AppEnv = {
	Variables: { requestId: string; signal: AbortSignal; context: RequestContext; locales: Locales };
};
