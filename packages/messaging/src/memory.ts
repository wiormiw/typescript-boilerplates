import type { Broker, Message } from '@starter/core';
import type { Resource } from '@starter/lib/lifecycle';

/** No broker: events are handled in this process. For development and single-instance deployments. */
export function memoryBroker(): Broker & Resource {
	const handlers: ((message: Message) => Promise<void>)[] = [];
	return {
		name: 'broker',
		// A throw leaves the outbox row unsent, so the relay tries again.
		publish: async (message) => {
			for (const handle of handlers) await handle(message);
		},
		subscribe: async (_consumer, handle) => void handlers.push(handle),
		[Symbol.asyncDispose]: async () => {},
	};
}
