import type { FlagsModule, WebhooksModule } from '@starter/core';
import { route } from '../routes.ts';

export const webhooksRoutes = (webhooks: WebhooksModule, gate: FlagsModule['gated']) => [
	route('post', '/api/webhooks', gate('webhooks', webhooks.create), { status: 201 }),
	route('get', '/api/webhooks', gate('webhooks', webhooks.list)),
	route('delete', '/api/webhooks/:endpointId', gate('webhooks', webhooks.remove)),
];
