import {
	ROLES,
	type Accounts,
	type Mail,
	type PasswordHasher,
	type RequestContext,
	type Role,
	type Scope,
	type TenantId,
	type UserId,
} from '@starter/core';
import { authTables, type Database } from '@starter/postgres';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { bearer, emailOTP, openAPI, twoFactor } from 'better-auth/plugins';
import { AsyncLocalStorage } from 'node:async_hooks';

export type Identity = Pick<RequestContext, 'userId' | 'tenantId' | 'role'>;

export interface AuthOptions {
	readonly db: Database;
	readonly secret: string;
	/** Where clients reach this API. Links in mail and the OAuth redirect are built from it. */
	readonly baseUrl: string;
	readonly trustedOrigins: readonly string[];
	readonly hasher: PasswordHasher;
	readonly newId: () => string;
	readonly sessionTtlS: number;
	/** When set, nobody signs in before following the link in the mail sent at sign-up. */
	readonly requireEmailVerification: boolean;
	/** Sends are queued by the mail module; a user's tenant is the scope. */
	readonly sendMail: (mail: Mail, scope: Scope) => Promise<void>;
	readonly tenantOfEmail: (email: string) => Promise<TenantId | undefined>;
	/** Google sign-in is offered only when both are set. */
	readonly google?: { readonly clientId: string; readonly clientSecret: string } | undefined;
	/** Serves the library's own reference at `/auth/reference`. */
	readonly docs: boolean;
}

export interface AuthService {
	/** Serves every `/auth/*` endpoint of the library. */
	readonly handler: (request: Request) => Promise<Response>;
	/** The caller of a `Bearer <session token>` header; the tenant and role come from our own user row. */
	authenticate(authorization: string | undefined): Promise<Identity | undefined>;
	readonly accounts: Accounts;
}

/**
 * Who a sign-up is for, set only by `accounts.open` around its own call. AsyncLocalStorage carries it down that
 * call's async chain and nowhere else, so a request that arrives meanwhile sees nothing. The hook below does not
 * rely on that alone: it also refuses anything that came over HTTP, and an account for another address.
 */
const opening = new AsyncLocalStorage<{ tenantId: TenantId; role: Role; email: string }>();

export function createAuth(options: AuthOptions): AuthService {
	const { sendMail, tenantOfEmail } = options;
	// Our `tenantId` column is on the user the library hands to every callback, but its types do not know it.
	const scopeOf = (user: object): Scope => ({
		tenantId: (user as { tenantId: TenantId }).tenantId,
	});

	const auth = betterAuth({
		database: drizzleAdapter(options.db as never, { provider: 'pg', schema: authTables }),
		secret: options.secret,
		baseURL: options.baseUrl,
		basePath: '/auth',
		trustedOrigins: [...options.trustedOrigins],
		advanced: { database: { generateId: () => options.newId() } },
		session: { expiresIn: options.sessionTtlS },
		// Our limiter throttles sign-in by email and by address across instances; the library's would be
		// per instance (memory) or one more table (database).
		rateLimit: { enabled: false },
		emailAndPassword: {
			enabled: true,
			minPasswordLength: 10,
			maxPasswordLength: 200,
			requireEmailVerification: options.requireEmailVerification,
			// Passwords are hashed by the same argon2 the runtime already supplies, not the library's scrypt.
			password: {
				hash: (password) => options.hasher.hash(password),
				verify: ({ hash, password }) => options.hasher.verify(hash, password),
			},
			sendResetPassword: async ({ user, url }) => {
				await sendMail(
					{ to: user.email, subject: 'Reset your password', text: `Reset it here:\n${url}\n` },
					scopeOf(user),
				);
			},
		},
		emailVerification: {
			sendOnSignUp: options.requireEmailVerification,
			sendVerificationEmail: async ({ user, url }) => {
				await sendMail(
					{ to: user.email, subject: 'Confirm your email', text: `Confirm it here:\n${url}\n` },
					scopeOf(user),
				);
			},
		},
		socialProviders: options.google
			? {
					google: {
						...options.google,
						// A Google sign-in may only join an account that already exists: a new user needs a tenant.
						disableImplicitSignUp: true,
					},
				}
			: {},
		user: {
			modelName: 'users',
			additionalFields: {
				// Not `required`: that is checked before our hook runs. The column is NOT NULL, and the hook below
				// is the only way in.
				tenantId: { type: 'string', required: false, input: false },
				role: { type: 'string', required: false, input: false },
			},
		},
		databaseHooks: {
			user: {
				create: {
					before: async (user, context) => {
						const who = opening.getStore();
						// `request` is set only when the call came in over HTTP; ours are direct calls.
						if (!who || context?.request || who.email !== user.email.toLowerCase())
							throw new APIError('FORBIDDEN', { message: 'Sign-up is closed.' });
						return { data: { ...user, tenantId: who.tenantId, role: who.role } };
					},
				},
			},
		},
		plugins: [
			bearer(),
			twoFactor({
				issuer: 'Starter',
				otpOptions: {
					sendOTP: async ({ user, otp }) => {
						await sendMail(
							{ to: user.email, subject: 'Your sign-in code', text: `Your code is ${otp}\n` },
							scopeOf(user),
						);
					},
				},
			}),
			emailOTP({
				disableSignUp: true,
				sendVerificationOTP: async ({ email, otp, type }) => {
					// Say nothing about unknown addresses: the answer is the same either way.
					const tenantId = await tenantOfEmail(email);
					if (!tenantId) return;
					await sendMail(
						{ to: email, subject: `Your ${type} code`, text: `Your code is ${otp}\n` },
						{ tenantId },
					);
				},
			}),
			...(options.docs ? [openAPI()] : []),
		],
	});

	return {
		handler: (request) => auth.handler(request),
		async authenticate(authorization) {
			if (!authorization?.startsWith('Bearer ')) return undefined;
			// shortcut: one session and one user read per request; add `secondaryStorage` (Redis) when that shows up.
			const found = await auth.api
				.getSession({ headers: new Headers({ authorization }) })
				.catch(() => null);
			const user = found?.user as { id: string; tenantId?: string; role?: string } | undefined;
			if (!user?.tenantId || !ROLES.includes(user.role as Role)) return undefined;
			return {
				userId: user.id as UserId,
				tenantId: user.tenantId as TenantId,
				role: user.role as Role,
			};
		},
		accounts: {
			async open({ tenantId, role, email, password, signIn }) {
				try {
					const { headers, response } = await opening.run(
						{ tenantId, role, email: email.toLowerCase() },
						() =>
							auth.api.signUpEmail({
								// The part of the address before the @ stands in for a display name.
								body: { email, password, name: email.split('@')[0]! },
								returnHeaders: true,
							}),
					);
					const token = headers.get('set-auth-token') ?? undefined;
					if (!signIn && response.token) {
						// A member added by an owner has not signed in; drop the session sign-up opened for them.
						await auth.api.revokeSession({
							body: { token: response.token },
							headers: new Headers({ authorization: `Bearer ${token}` }),
						});
					}
					return { userId: response.user.id as UserId, token: signIn ? token : undefined };
				} catch (error) {
					if (
						error instanceof APIError &&
						error.body?.code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'
					)
						return undefined;
					throw error;
				}
			},
		},
	};
}
