import { ok } from '@starter/lib/result';
import type { Instrumentation, Scope } from '../kernel/ports.ts';
import { Page, type PageRequest } from '../kernel/schemas.ts';
import { operations, type UseCase } from '../kernel/use-case.ts';

export interface AuditEntry {
	readonly table: string;
	readonly rowId: string | null;
	readonly action: string;
	readonly userId: string | null;
	readonly at: Temporal.Instant;
}

/** Reads one page of the tenant's audit log, newest first. */
export type AuditReader = (request: PageRequest, scope: Scope) => Promise<AuditEntry[]>;

export type AuditModule = ReturnType<typeof createAuditModule>;

/** The database writes the trail itself (triggers), so no use case can forget to. This only reads it. */
export function createAuditModule(deps: { read: AuditReader; instrumentation: Instrumentation }) {
	const { guarded } = operations('audit', deps.instrumentation);
	const list: UseCase<PageRequest, AuditEntry[]> = async (request, context) =>
		ok(await deps.read(request, context));
	return { list: guarded('list', 'audit:read', Page, list) };
}
