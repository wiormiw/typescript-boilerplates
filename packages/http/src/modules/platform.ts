import type { AuditModule, FlagsModule } from '@starter/core';
import { route } from '../routes.ts';

/** What every project has: switching features on and off per tenant, and reading the audit trail. */
export const platformRoutes = (flags: FlagsModule, audit: AuditModule) => [
	route('get', '/api/flags', flags.list),
	route('put', '/api/flags/:flag', flags.set),
	route('get', '/api/audit', audit.list),
];
