/** What can be left out. `paths` are deleted; `<feature:x>` blocks elsewhere go with them. */
export const FEATURES = {
	todos: {
		about: 'sample aggregate (todo lists), to read and then replace with your own',
		paths: [
			'packages/core/src/todos',
			'docs/follow-a-request.md',
			'packages/core/test/todos.test.ts',
			'packages/postgres/src/modules/todos.ts',
			'packages/postgres/migrations/010_todos.sql',
			'packages/http/src/modules/todos.ts',
			'packages/postgres/src/schema/todos.ts',
			'tests/e2e/todos.test.ts',
			'tests/e2e/todo-helpers.ts',
			'tests/e2e/todos-notifications.test.ts',
			'tests/e2e/todos-webhooks.test.ts',
		],
	},
	notifications: {
		about: 'in-app notifications, live over SSE and WebSocket',
		paths: [
			'packages/core/src/notifications',
			'packages/postgres/src/modules/notifications.ts',
			'packages/postgres/migrations/020_notifications.sql',
			'packages/http/src/modules/notifications.ts',
			'packages/postgres/src/schema/notifications.ts',
			'packages/redis/src/realtime.ts',
			'tests/e2e/notifications.test.ts',
			'packages/http/test/live-streams.test.ts',
			'tests/e2e/todos-notifications.test.ts',
		],
	},
	webhooks: {
		about: 'signed outgoing webhooks with retries and SSRF guard',
		paths: [
			'packages/core/src/webhooks',
			'packages/postgres/src/modules/webhooks.ts',
			'packages/postgres/migrations/030_webhooks.sql',
			'packages/system/src/webhook-sender.ts',
			'packages/system/test/webhook-sender.test.ts',
			'packages/http/src/modules/webhooks.ts',
			'packages/postgres/src/schema/webhooks.ts',
			'tests/e2e/webhooks.test.ts',
			'tests/e2e/todos-webhooks.test.ts',
		],
	},
	files: {
		about: 'file upload and download',
		paths: [
			'packages/core/src/files',
			'packages/postgres/src/modules/files.ts',
			'packages/postgres/migrations/040_files.sql',
			'packages/system/src/blobs.ts',
			'packages/http/src/modules/files.ts',
			'packages/postgres/src/schema/files.ts',
			'tests/e2e/files.test.ts',
			'packages/core/test/files.test.ts',
		],
	},
	billing: {
		about: 'plans, invoices and a signed payment webhook',
		paths: [
			'packages/core/src/billing',
			'packages/core/test/money.test.ts',
			'packages/postgres/src/modules/billing.ts',
			'packages/postgres/migrations/050_billing.sql',
			'packages/http/src/modules/billing.ts',
			'packages/postgres/src/schema/billing.ts',
			'tests/e2e/billing.test.ts',
		],
	},
} as const;

export const RUNTIMES = {
	node: { paths: ['apps/node'] },
	bun: { paths: ['apps/bun'] },
} as const;

export type Feature = keyof typeof FEATURES;
export type Runtime = keyof typeof RUNTIMES;
