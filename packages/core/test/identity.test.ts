import { describe, expect, it } from 'vitest';
import { createIdentityModule, type Accounts, type TenantId, type UserId } from '../src/index.ts';

const instrumentation = {
	logger: { info() {}, warn() {}, error() {} },
	span: <T>(_: string, work: () => Promise<T>) => work(),
} as never;
const input = { tenantName: 'Acme', email: ' Ada@Example.test ', password: 'correct horse' };

function setup(open: Accounts['open']) {
	const tenants = new Set<string>();
	const identity = createIdentityModule({
		store: {
			findByEmail: async () => undefined,
			findById: async () => undefined,
			createTenant: async (id) => void tenants.add(id),
			removeTenant: async (id) => void tenants.delete(id),
		},
		accounts: { open },
		newId: () => 'tenant-1',
		instrumentation,
	});
	return { identity, tenants };
}

describe('register', () => {
	it('opens the owner account in the new tenant, with the email trimmed and lower-cased', async () => {
		let asked: Parameters<Accounts['open']>[0] | undefined;
		const { identity, tenants } = setup(async (account) => {
			asked = account;
			return { userId: 'u1' as UserId, token: 'tok' };
		});
		const result = await identity.register(input, {});
		expect(result).toEqual({
			ok: true,
			value: { userId: 'u1', tenantId: 'tenant-1', accessToken: 'tok' },
		});
		expect(asked).toMatchObject({
			tenantId: 'tenant-1' as TenantId,
			role: 'owner',
			email: 'ada@example.test',
		});
		expect([...tenants]).toEqual(['tenant-1']);
	});

	it('removes the new tenant when the email turns out to be taken', async () => {
		const { identity, tenants } = setup(async () => undefined);
		const result = await identity.register(input, {});
		expect(result).toMatchObject({ ok: false, error: { code: 'identity.email_taken' } });
		expect(tenants.size).toBe(0);
	});

	it('removes the new tenant when opening the account fails, and still reports the failure', async () => {
		const { identity, tenants } = setup(async () => {
			throw new Error('database down');
		});
		await expect(identity.register(input, {})).rejects.toThrow('database down');
		expect(tenants.size).toBe(0);
	});
});
