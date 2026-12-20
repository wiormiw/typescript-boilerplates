import { defineMiddleware } from 'hono/handler';
import type { Locales } from '../i18n.ts';
import type { AppEnv } from '../types.ts';

/** Makes the language catalogs available to handlers and error replies. */
export const withLocales = (locales: Locales) =>
	defineMiddleware<AppEnv>((c, next) => (c.set('locales', locales), next()));
