import { expect, it } from 'vitest';
import { suite } from './harness.ts';

suite('notifications', ({ newTenant, server }) => {
	// Last on purpose: it stops the server.
	it('closes an open stream when the process is told to stop', async () => {
		const { token } = await newTenant();
		const stream = await fetch(`${server().url}/stream/notifications`, {
			headers: { authorization: `Bearer ${token}` },
		});
		const drained = stream.text().catch(() => 'closed');
		const exited = new Promise<number | null>((resolve) => server().process.once('exit', resolve));
		server().process.kill('SIGTERM');
		await drained;
		expect(await exited).toBe(0);
	}, 20_000);
});
