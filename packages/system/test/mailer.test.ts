import type { Logger } from '@starter/lib/log';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consoleMailer, resendMailer } from '../src/index.ts';

const mail = { to: 'ada@example.test', subject: 'Hello', text: 'Your code is 123456' };

describe('resendMailer', () => {
	const requests: { headers: IncomingHttpHeaders; body: any }[] = [];
	let answer = 200;
	let baseUrl = '';
	const server = createServer(async (request, response) => {
		let raw = '';
		for await (const chunk of request) raw += chunk;
		requests.push({ headers: request.headers, body: JSON.parse(raw) });
		response.writeHead(answer, { 'content-type': 'application/json' });
		response.end(answer === 200 ? '{"id":"1"}' : '{"message":"rate limited"}');
	});
	beforeAll(async () => {
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});
	afterAll(() => void server.close());
	const mailer = () =>
		resendMailer({ apiKey: 'key-1', from: 'Acme <hi@acme.test>', baseUrl, timeoutMs: 2000 });

	it('posts the mail with the key, the sender and the idempotency key', async () => {
		answer = 200;
		await mailer().send(mail, 'mail-1');
		const { headers, body } = requests.at(-1)!;
		expect(headers.authorization).toBe('Bearer key-1');
		expect(headers['idempotency-key']).toBe('mail-1');
		expect(body).toEqual({
			from: 'Acme <hi@acme.test>',
			to: ['ada@example.test'],
			subject: 'Hello',
			text: mail.text,
		});
	});

	it('throws on a refusal, with the status and the reason, so the job is retried', async () => {
		answer = 429;
		await expect(mailer().send(mail, 'mail-2')).rejects.toThrow(/429.*rate limited/);
	});
});

describe('consoleMailer', () => {
	const logged: object[] = [];
	const logger = { info: (fields: object) => logged.push(fields) } as unknown as Logger;

	it('shows the text in development and never in production', async () => {
		await consoleMailer(logger, { production: false }).send(mail, 'a');
		await consoleMailer(logger, { production: true }).send(mail, 'b');
		expect(logged[0]).toMatchObject({ text: mail.text });
		expect(logged[1]).not.toHaveProperty('text');
	});
});
