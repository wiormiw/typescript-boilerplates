import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicOnly, webhookSender } from '../src/webhook-sender.ts';
import { verifySignature } from '../src/crypto.ts';

const hits: { headers: Record<string, unknown>; body: string }[] = [];
let answer = 200;
const receiver = createServer(async (req, res) => {
	let body = '';
	for await (const chunk of req) body += chunk;
	hits.push({ headers: req.headers, body });
	res.writeHead(answer, answer === 302 ? { location: 'http://127.0.0.1:1/' } : {}).end();
});
let url = '';
beforeAll(
	() =>
		new Promise<void>((done) =>
			receiver.listen(0, '127.0.0.1', () => {
				url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
				done();
			}),
		),
);
afterAll(() => void receiver.close());

describe('publicOnly', () => {
	it('refuses, at connect time, a name that resolves to a private address', async () => {
		const port = (receiver.address() as AddressInfo).port;
		const failure = await new Promise<NodeJS.ErrnoException>((done) =>
			request(`http://localhost:${port}/`, { lookup: publicOnly }, () =>
				done(new Error('connected')),
			)
				.once('error', done)
				.end(),
		);
		expect(failure.code).toBe('EPRIVATE');
		expect(hits).toHaveLength(0);
	});
});

describe('send', () => {
	// allowPrivate: the receiver is on this machine.
	const { send } = webhookSender({ timeoutMs: 1000, allowPrivate: true });

	it('posts the body once, signed so the receiver can check it', async () => {
		answer = 200;
		await send(url, 'secret', 'msg-1', '{"a":1}');
		const hit = hits.at(-1)!;
		expect(hit.body).toBe('{"a":1}');
		expect(hit.headers['webhook-id']).toBe('msg-1');
		expect(verifySignature('secret', hit.body, hit.headers['webhook-signature'] as string)).toBe(
			true,
		);
	});

	it('treats a redirect as a failure instead of following it', async () => {
		answer = 302;
		await expect(send(url, 'secret', 'msg-2', '{}')).rejects.toThrow('receiver answered 302');
	});

	it('throws on a refusal, so the job is retried', async () => {
		answer = 500;
		await expect(send(url, 'secret', 'msg-3', '{}')).rejects.toThrow('receiver answered 500');
	});
});
