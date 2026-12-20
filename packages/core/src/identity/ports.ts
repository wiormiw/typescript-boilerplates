import type { Role } from '../kernel/permissions.ts';
import type { TenantId, UserId } from '../kernel/types.ts';

export interface User {
	readonly id: UserId;
	readonly tenantId: TenantId;
	readonly email: string;
	readonly role: Role;
	readonly twoFactorEnabled: boolean;
}

/** Accounts are looked up before a tenant is known, so this store is not tenant-scoped. */
export interface IdentityStore {
	findByEmail(email: string): Promise<User | undefined>;
	findById(id: UserId): Promise<User | undefined>;
	createTenant(id: TenantId, name: string): Promise<void>;
	removeTenant(id: TenantId): Promise<void>;
}

export interface NewAccount {
	readonly tenantId: TenantId;
	readonly role: Role;
	readonly email: string;
	readonly password: string;
	/** Also sign the new user in and hand back a token. */
	readonly signIn: boolean;
}

/**
 * Credentials, sessions, two-factor and social sign-in belong to the auth library behind this port. What stays
 * ours is who may exist (a user needs a tenant and a role) and what they may do there.
 */
export interface Accounts {
	/** Undefined when the email is already taken. `token` is set only when `signIn` was asked for and allowed. */
	open(account: NewAccount): Promise<{ userId: UserId; token: string | undefined } | undefined>;
}

export interface PasswordHasher {
	hash(password: string): Promise<string>;
	verify(hash: string, password: string): Promise<boolean>;
}

export interface Secrets {
	random(): string;
	digest(value: string): string;
	encrypt(plain: string): string;
	decrypt(sealed: string): string;
}

export interface Totp {
	newSecret(): string;
	uri(secret: string, account: string): string;
	/** The time step the code belongs to, or undefined when it does not match. */
	match(secret: string, code: string, at: Temporal.Instant): number | undefined;
}
