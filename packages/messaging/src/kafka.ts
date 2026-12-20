import type { Broker, Logger, Message } from '@starter/core';
import type { Resource } from '@starter/lib/lifecycle';
import {
	Admin,
	Consumer,
	MessagesStreamFallbackModes,
	MessagesStreamModes,
	ProduceAcks,
	Producer,
	stringDeserializers,
	stringSerializers,
} from '@platformatic/kafka';

export interface KafkaOptions {
	readonly topic?: string;
	readonly deadTopic?: string;
	/** Partitions of a topic this broker creates. More partitions let more instances of a consumer share the work. */
	readonly partitions?: number;
}

const ATTEMPTS = 2;

/**
 * Kafka: one topic for every event, keyed by tenant so a tenant's events stay in order. Each consumer
 * is its own consumer group, so every consumer sees every event, as with the RabbitMQ fan-out. A message
 * is committed only after it was handled; one that fails twice goes to the dead-letter topic.
 */
export function kafkaBroker(
	brokers: readonly string[],
	logger: Logger,
	{ topic = 'events', deadTopic = 'events.dead', partitions = 3 }: KafkaOptions = {},
): Broker & Resource {
	const common = { clientId: 'starter', bootstrapBrokers: [...brokers] };
	const producer = new Producer({ ...common, serializers: stringSerializers, idempotent: true });
	const closers: (() => Promise<void>)[] = [];
	const running = new Set<Promise<void>>();
	let healthy = false;
	let draining = false;

	return {
		name: 'broker',
		async start() {
			const admin = new Admin(common);
			try {
				// Topics are made here so the first publish never waits on auto-creation.
				const missing = async () => {
					const existing = (await admin.listTopics()) as string[];
					return [topic, deadTopic].filter((name) => !existing.includes(name));
				};
				const toCreate = await missing();
				if (toCreate.length > 0) {
					await admin
						.createTopics({ topics: toCreate, partitions, replicas: 1 })
						.catch(async (error: unknown) => {
							// Another instance starting at the same moment may have made them first.
							if ((await missing()).length > 0) throw error;
						});
				}
			} finally {
				await admin.close();
			}
			healthy = true;
		},
		check: async () => ({ ok: healthy }),
		// Resolves once the leader and its replicas have the message.
		publish: async (message) => {
			await producer.send({
				acks: ProduceAcks.ALL,
				messages: [
					{
						topic,
						key: message.tenantId,
						value: JSON.stringify(message),
						headers: { type: message.type, id: message.id },
					},
				],
			});
		},
		async subscribe(name, handle) {
			const consumer = new Consumer({
				...common,
				groupId: name,
				deserializers: stringDeserializers,
			});
			const stream = await consumer.consume({
				topics: [topic],
				autocommit: false,
				mode: MessagesStreamModes.COMMITTED,
				// shortcut: a consumer that has never run starts at the oldest retained event, so none is
				// missed but a new consumer replays history (7 days by default); use LATEST to skip it.
				fallbackMode: MessagesStreamFallbackModes.EARLIEST,
			});
			closers.push(async () => {
				await stream.close();
				await consumer.close();
			});

			const loop = (async () => {
				// One at a time: the order within a partition is the point of using Kafka.
				for await (const record of stream) {
					const message = JSON.parse(record.value) as Message;
					for (let attempt = 1; ; attempt++) {
						try {
							await handle(message);
							break;
						} catch (error) {
							logger.error({ err: error, consumer: name, attempt }, 'message handling failed');
							if (attempt < ATTEMPTS) continue;
							// A poison message goes aside so the ones behind it are not held up.
							await producer.send({
								acks: ProduceAcks.ALL,
								messages: [
									{
										topic: deadTopic,
										key: record.key,
										value: record.value,
										headers: { consumer: name, error: String(error) },
									},
								],
							});
							break;
						}
					}
					await record.commit();
				}
			})()
				.catch((error: unknown) => {
					if (draining) return;
					healthy = false;
					logger.error({ err: error, consumer: name }, 'consumer stopped');
				})
				.finally(() => running.delete(loop));
			running.add(loop);
		},
		async drain() {
			draining = true;
			await Promise.all(closers.splice(0).map((close) => close()));
			await Promise.all(running);
		},
		async [Symbol.asyncDispose]() {
			healthy = false;
			await producer.close();
		},
	};
}
