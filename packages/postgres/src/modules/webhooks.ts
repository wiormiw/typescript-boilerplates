import type { Endpoint, WebhookStore } from '@starter/core';
import { eq } from 'drizzle-orm';
import { firstDelivery, inTenant, type Database } from '../database.ts';
import { jobs } from '../schema/platform.ts';
import { webhookEndpoints } from '../schema/webhooks.ts';

export function webhookStore(db: Database): WebhookStore {
	const columns = {
		id: webhookEndpoints.id,
		url: webhookEndpoints.url,
		secret: webhookEndpoints.secret,
		eventTypes: webhookEndpoints.eventTypes,
	};
	return {
		add: (endpoint, scope) =>
			inTenant(db, scope, async (tx) => {
				await tx.insert(webhookEndpoints).values({ ...endpoint, tenantId: scope.tenantId });
			}),
		list: (scope) =>
			inTenant(
				db,
				scope,
				async (tx) => (await tx.select(columns).from(webhookEndpoints)) as Endpoint[],
			),
		find: (id, scope) =>
			inTenant(db, scope, async (tx) => {
				const [row] = await tx
					.select(columns)
					.from(webhookEndpoints)
					.where(eq(webhookEndpoints.id, id));
				return row as Endpoint | undefined;
			}),
		remove: (id, scope) =>
			inTenant(db, scope, async (tx) => {
				const rows = await tx
					.delete(webhookEndpoints)
					.where(eq(webhookEndpoints.id, id))
					.returning({ id: webhookEndpoints.id });
				return rows.length > 0;
			}),
		enqueueOnce: (messageId, type, scope, job) =>
			inTenant(db, scope, async (tx) => {
				if (!(await firstDelivery(tx, 'webhooks', messageId, scope))) return;
				const subscribed = ((await tx.select(columns).from(webhookEndpoints)) as Endpoint[]).filter(
					(e) => e.eventTypes.includes(type),
				);
				if (subscribed.length === 0) return;
				await tx
					.insert(jobs)
					.values(subscribed.map((e) => ({ ...job(e), tenantId: scope.tenantId })));
			}),
	};
}
