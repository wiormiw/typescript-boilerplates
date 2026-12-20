import type { Broker, Logger, Message } from '@starter/core';
import type { Resource } from '@starter/lib/lifecycle';
import amqp, { type Channel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';

const EXCHANGE = 'events';
const DEAD = 'events.dead';

/** RabbitMQ: a durable fan-out exchange, one queue per consumer, and a dead-letter queue. */
export function rabbitBroker(url: string, logger: Logger): Broker & Resource {
	let connection: Awaited<ReturnType<typeof amqp.connect>> | undefined;
	let publisher: ConfirmChannel;
	let consumer: Channel;
	let healthy = false;
	const tags: string[] = [];
	const running = new Set<Promise<void>>();

	return {
		name: 'broker',
		async start() {
			connection = await amqp.connect(url);
			// shortcut: no reconnect; readiness fails and the orchestrator restarts the process.
			connection.on('error', (err: unknown) => logger.error({ err }, 'broker connection error'));
			connection.on('close', () => (healthy = false));
			publisher = await connection.createConfirmChannel();
			consumer = await connection.createChannel();
			await consumer.prefetch(10);
			await publisher.assertExchange(EXCHANGE, 'fanout', { durable: true });
			await publisher.assertExchange(DEAD, 'fanout', { durable: true });
			await publisher.assertQueue(DEAD, { durable: true });
			await publisher.bindQueue(DEAD, DEAD, '');
			healthy = true;
		},
		check: async () => ({ ok: healthy }),
		// Resolves once the broker has confirmed it holds the message.
		publish: (message) =>
			new Promise((resolve, reject) => {
				publisher.publish(
					EXCHANGE,
					message.type,
					Buffer.from(JSON.stringify(message)),
					{ persistent: true, messageId: message.id },
					(error) => (error ? reject(error) : resolve()),
				);
			}),
		async subscribe(name, handle) {
			await consumer.assertQueue(name, { durable: true, deadLetterExchange: DEAD });
			await consumer.bindQueue(name, EXCHANGE, '');
			const process = async (delivery: ConsumeMessage) => {
				try {
					await handle(JSON.parse(delivery.content.toString()) as Message);
					consumer.ack(delivery);
				} catch (error) {
					logger.error({ err: error, consumer: name }, 'message handling failed');
					// Once more, then to the dead-letter queue, so a poison message cannot loop.
					consumer.nack(delivery, false, !delivery.fields.redelivered);
				}
			};
			const { consumerTag } = await consumer.consume(name, (delivery) => {
				if (!delivery) return;
				const task = process(delivery).finally(() => running.delete(task));
				running.add(task);
			});
			tags.push(consumerTag);
		},
		async drain() {
			await Promise.all(tags.splice(0).map((tag) => consumer.cancel(tag)));
			await Promise.all(running);
		},
		async [Symbol.asyncDispose]() {
			healthy = false;
			await connection?.close();
		},
	};
}
