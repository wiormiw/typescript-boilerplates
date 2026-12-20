import { describe, expect, it } from 'vitest';
import { createMailModule, SEND_MAIL, type Job, type Mail, type Scope } from '../src/index.ts';

const scope = { tenantId: 't1' } as unknown as Scope;
const setup = () => {
	const queued: Job[] = [];
	const sent: { mail: Mail; key: string }[] = [];
	const mail = createMailModule({
		mailer: { send: async (m, key) => void sent.push({ mail: m, key }) },
		queue: { enqueue: async (job) => void queued.push(job) },
		newId: () => 'id-1',
	});
	return { mail, queued, sent };
};

describe('mail module', () => {
	it('queues instead of sending, and the queued job sends with its id as the idempotency key', async () => {
		const { mail, queued, sent } = setup();
		await mail.send({ to: 'ada@example.test', subject: 'Hi', text: 'Body' }, scope);
		expect(sent).toEqual([]);
		expect(queued).toEqual([
			{
				type: SEND_MAIL,
				payload: { id: 'id-1', to: 'ada@example.test', subject: 'Hi', text: 'Body' },
			},
		]);

		await mail.deliver(queued[0]!.payload);
		expect(sent).toEqual([
			{ mail: { to: 'ada@example.test', subject: 'Hi', text: 'Body' }, key: 'id-1' },
		]);
	});

	it('refuses a job whose payload is not a mail, so a bad row fails instead of sending nonsense', async () => {
		const { mail, sent } = setup();
		await expect(
			mail.deliver({ id: 'x', to: 'not-an-address', subject: 's', text: 't' }),
		).rejects.toThrow();
		expect(sent).toEqual([]);
	});
});
