import { sql, type SQL } from 'drizzle-orm';
import { customType, uuid } from 'drizzle-orm/pg-core';

/** Drizzle's jsonb on Bun.SQL encodes twice and stores a string. Text first is right on both drivers. */
export const json = customType<{ data: unknown; driverData: unknown }>({
	dataType: () => 'jsonb',
	toDriver: (value): SQL => sql`${JSON.stringify(value)}::text::jsonb`,
});
/**
 * timestamptz as a Temporal.Instant. node-postgres hands back text, Bun.SQL a Date.
 * shortcut: Bun's Date holds milliseconds, so sub-millisecond precision survives only on Node.
 */
export const instant = customType<{ data: Temporal.Instant; driverData: string | Date }>({
	dataType: () => 'timestamp with time zone',
	toDriver: (value) => value.toString(),
	fromDriver: (value) =>
		value instanceof Date
			? Temporal.Instant.fromEpochMilliseconds(value.getTime())
			: Temporal.Instant.from(value),
});
export const at = (name: string) => instant(name);
export const id = () => uuid('id').primaryKey();
export const tenantId = () => uuid('tenant_id').notNull();
