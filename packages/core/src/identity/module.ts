import { err, ok, type Result } from '@starter/lib/result';
import * as v from 'valibot';
import { conflict, unauthorized, type Conflict, type Unauthorized } from '../kernel/errors.ts';
import { ROLES } from '../kernel/permissions.ts';
import type { Instrumentation, PublicContext } from '../kernel/ports.ts';
import { Nothing } from '../kernel/schemas.ts';
import type { TenantId, UserId } from '../kernel/types.ts';
import { operations, type UseCase } from '../kernel/use-case.ts';
import type { Accounts, IdentityStore } from './ports.ts';

const email = v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(254));
const password = v.pipe(v.string(), v.minLength(10), v.maxLength(200));

export const Register = v.strictObject({
	tenantName: v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(100)),
	email,
	password,
});
export const AddMember = v.strictObject({ email, password, role: v.picklist(ROLES) });

export interface IdentityDeps {
	readonly store: IdentityStore;
	readonly accounts: Accounts;
	readonly newId: () => string;
	readonly instrumentation: Instrumentation;
}

export interface Registered {
	readonly userId: UserId;
	readonly tenantId: TenantId;
	/** Absent when the tenant requires the email to be verified before the first sign-in. */
	readonly accessToken: string | undefined;
}

export type IdentityModule = ReturnType<typeof createIdentityModule>;

/**
 * Signing in, two-factor, password reset, one-time codes and Google are the auth library's endpoints under
 * `/auth` (see docs/auth.md). This module is what that library cannot know: tenants, roles, who may add whom.
 */
export function createIdentityModule({ store, accounts, newId, instrumentation }: IdentityDeps) {
	const { open, guarded } = operations('identity', instrumentation);

	const register: UseCase<
		v.InferOutput<typeof Register>,
		Registered,
		Conflict,
		PublicContext
	> = async (input) => {
		if (await store.findByEmail(input.email)) return err(conflict('identity.email_taken'));
		const tenantId = newId() as TenantId;
		await store.createTenant(tenantId, input.tenantName);
		// Two writes the auth library keeps apart, so a failed second one undoes the first by hand.
		// shortcut: a crash between them still leaves an empty tenant, which is harmless; sweep them if it matters.
		const opened = await accounts
			.open({ tenantId, role: 'owner', email: input.email, password: input.password, signIn: true })
			.catch(async (error: unknown) => {
				await store.removeTenant(tenantId);
				throw error;
			});
		if (!opened) {
			await store.removeTenant(tenantId);
			return err(conflict('identity.email_taken'));
		}
		return ok({ userId: opened.userId, tenantId, accessToken: opened.token });
	};

	const me: UseCase<
		object,
		{ id: UserId; email: string; role: string; twoFactorEnabled: boolean },
		Unauthorized
	> = async (_, context) => {
		const user = await store.findById(context.userId);
		return user
			? ok({
					id: user.id,
					email: user.email,
					role: user.role,
					twoFactorEnabled: user.twoFactorEnabled,
				})
			: err(unauthorized('identity.gone'));
	};

	const addMember: UseCase<v.InferOutput<typeof AddMember>, { id: UserId }, Conflict> = async (
		input,
		context,
	): Promise<Result<{ id: UserId }, Conflict>> => {
		const opened = await accounts.open({ ...input, tenantId: context.tenantId, signIn: false });
		return opened ? ok({ id: opened.userId }) : err(conflict('identity.email_taken'));
	};

	return {
		register: open('register', Register, register),
		me: guarded('me', 'account:manage', Nothing, me),
		addMember: guarded('addMember', 'members:manage', AddMember, addMember),
	};
}
