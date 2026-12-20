import { readFileSync } from 'node:fs';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { Authenticate } from '../src/auth.ts';
import { createLocales } from '../src/i18n.ts';
import { withLocales } from '../src/middleware/index.ts';
import { liveStreams } from '../src/modules/notifications.ts';
import type { AppEnv } from '../src/types.ts';

const en = JSON.parse(readFileSync(new URL('../../../locales/en.json', import.meta.url), 'utf8'));
const identity = { userId: 'u1', tenantId: 't1', role: 'member' } as const;

/** The app with fakes: `valid` decides whether the token still authenticates. */
function setup() {
	const state = { valid: true, subscribed: 0, unsubscribed: 0 };
	const authenticate = (async () => (state.valid ? identity : undefined)) as Authenticate;
	let socket: (() => Record<string, (...args: any[]) => unknown>) | undefined;
	const app = new Hono<AppEnv>();
	app.use(withLocales(createLocales({ en })));
	app.use((c, next) => (c.set('signal', new AbortController().signal), next()));
	liveStreams(app, {
		authenticate,
		realtime: {
			publish: async () => {},
			subscribe: () => (state.subscribed++, () => void state.unsubscribed++),
		},
		closing: new AbortController().signal,
		upgradeWebSocket: ((factory: typeof socket) => ((socket = factory), () => {})) as never,
		recheckMs: 20,
	});
	const open = () =>
		app.request('/stream/notifications', { headers: { authorization: 'Bearer t' } });
	return { state, open, socket: () => socket!() };
}

describe('server-sent events', () => {
	it('refuses a sixth stream for one user on one pod', async () => {
		const { open } = setup();
		const opened = await Promise.all(Array.from({ length: 5 }, open));
		expect(opened.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
		expect((await open()).status).toBe(429);
		await Promise.all(opened.map((r) => r.body!.cancel()));
	});

	it('ends the stream once the session is no longer valid, and frees its slot', async () => {
		const { state, open } = setup();
		const response = await open();
		const reader = response.body!.getReader();
		await reader.read(); // `ready`
		state.valid = false;
		await vi.waitFor(async () => expect((await reader.read()).done).toBe(true), { timeout: 1000 });
		expect(state.unsubscribed).toBe(1);
	});
});

describe('websocket', () => {
	const fakeSocket = () => ({ close: vi.fn(), send: vi.fn() });

	it('subscribes once, even when the token is sent twice while the first is being checked', async () => {
		const { state, socket } = setup();
		const events = socket();
		const ws = fakeSocket();
		events.onOpen!({}, ws);
		await Promise.all([events.onMessage!({ data: 't' }, ws), events.onMessage!({ data: 't' }, ws)]);
		expect(state.subscribed).toBe(1);
		events.onClose!({}, ws);
		expect(state.unsubscribed).toBe(1);
	});

	it('does not subscribe a socket that closed while its token was being checked', async () => {
		const { state, socket } = setup();
		const events = socket();
		const ws = fakeSocket();
		events.onOpen!({}, ws);
		const checking = events.onMessage!({ data: 't' }, ws);
		events.onClose!({}, ws);
		await checking;
		expect(state.subscribed).toBe(0);
	});

	it('closes a live socket when its session is signed out', async () => {
		const { state, socket } = setup();
		const events = socket();
		const ws = fakeSocket();
		events.onOpen!({}, ws);
		await events.onMessage!({ data: 't' }, ws);
		state.valid = false;
		await vi.waitFor(() => expect(ws.close).toHaveBeenCalledWith(1008, 'signed out'), {
			timeout: 1000,
		});
		events.onClose!({}, ws);
	});
});
