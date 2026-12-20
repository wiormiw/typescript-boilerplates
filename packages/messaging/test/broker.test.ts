import type { Broker, Logger, Message, TenantId } from '@starter/core';
import type { Resource } from '@starter/lib/lifecycle';
import amqp from 'amqplib';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { kafkaBroker, memoryBroker, rabbitBroker } from '../src/index.ts';

const logger: Logger = { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger;
const message = (type = 'test.happened.v1'): Message => ({
	id: randomUUID(),
	tenantId: randomUUID() as TenantId,
	type,
	payload: { n: 1 },
});
const until = async (done: () => boolean, ms = 15_000) => {
	const end = performance.now() + ms;
	while (!done()) {
		if (performance.now() > end) throw new Error('timed out waiting');
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
};

type Started = Broker & Resource;
interface Candidate {
	readonly name: string;
	readonly make: () => Started;
	/** Whether a failing handler is redelivered and then set aside, rather than thrown at the publisher. */
	readonly retries: boolean;
	readonly cleanup?: (consumers: string[]) => Promise<void>;
}

const suffix = randomUUID().slice(0, 8);
const kafkaTopic = `events-test-${suffix}`;
const candidates: Candidate[] = [
	{ name: 'memory', make: memoryBroker, retries: false },
	{
		name: 'rabbitmq',
		make: () => rabbitBroker('amqp://127.0.0.1:4772', logger),
		retries: true,
		// Queues are durable and bound to the shared exchange; a left-over one would collect every later event.
		cleanup: async (consumers) => {
			const connection = await amqp.connect('amqp://127.0.0.1:4772');
			const channel = await connection.createChannel();
			for (const name of consumers) await channel.deleteQueue(name);
			await connection.close();
		},
	},
];
if (process.env['KAFKA_BROKERS']) {
	candidates.push({
		name: 'kafka',
		make: () =>
			kafkaBroker(process.env['KAFKA_BROKERS']!.split(','), logger, {
				topic: kafkaTopic,
				deadTopic: `${kafkaTopic}.dead`,
				partitions: 1,
			}),
		retries: true,
	});
}

// Every broker keeps the same promises, so a module never learns which one it runs on.
describe.each(candidates)('broker contract: $name', ({ make, retries, cleanup }) => {
	const names: string[] = [];
	const consumerName = (label: string) => {
		const name = `contract-${label}-${suffix}`;
		names.push(name);
		return name;
	};
	const brokers: Started[] = [];
	const started = async () => {
		const broker = make();
		await broker.start?.(new AbortController().signal);
		brokers.push(broker);
		return broker;
	};
	afterAll(async () => {
		for (const broker of brokers) {
			await broker.drain?.(AbortSignal.timeout(10_000));
			await broker[Symbol.asyncDispose]();
		}
		await cleanup?.(names);
	}, 30_000);

	it('hands every event to every consumer', async () => {
		const broker = await started();
		const seen = { a: [] as string[], b: [] as string[] };
		await broker.subscribe(consumerName('a'), async (m) => void seen.a.push(m.id));
		await broker.subscribe(consumerName('b'), async (m) => void seen.b.push(m.id));
		const sent = message();
		await broker.publish(sent);
		await until(() => seen.a.includes(sent.id) && seen.b.includes(sent.id));
	}, 30_000);

	it.runIf(retries)(
		'tries a failing handler again, and then it succeeds',
		async () => {
			const broker = await started();
			const attempts = new Map<string, number>();
			const done: string[] = [];
			const sent = message('test.flaky.v1');
			await broker.subscribe(consumerName('flaky'), async (m) => {
				// Other tests' events may be waiting too (Kafka starts a new consumer at the beginning of the topic).
				if (m.id !== sent.id) return;
				attempts.set(m.id, (attempts.get(m.id) ?? 0) + 1);
				if (attempts.get(m.id) === 1) throw new Error('first try fails');
				done.push(m.id);
			});
			await broker.publish(sent);
			await until(() => done.includes(sent.id));
			expect(attempts.get(sent.id)).toBe(2);
		},
		30_000,
	);

	it.runIf(retries)(
		'sets a poison message aside after two tries, and the next one still flows',
		async () => {
			const broker = await started();
			const attempts = new Map<string, number>();
			const done: string[] = [];
			await broker.subscribe(consumerName('poison'), async (m) => {
				attempts.set(m.id, (attempts.get(m.id) ?? 0) + 1);
				if (m.type === 'test.poison.v1') throw new Error('never works');
				done.push(m.id);
			});
			const poison = message('test.poison.v1');
			const fine = message();
			await broker.publish(poison);
			await broker.publish(fine);
			await until(() => done.includes(fine.id));
			expect(attempts.get(poison.id)).toBe(2);
		},
		30_000,
	);
});
