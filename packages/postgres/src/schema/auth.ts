import { boolean, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './platform.ts';

// better-auth reads and writes these with plain `Date`s and expects the property names below, so this file
// does not use the Temporal columns the rest of the schema does. The SQL is in 002_auth.sql.
const at = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable('users', {
	id: uuid('id').primaryKey(),
	tenantId: uuid('tenant_id')
		.notNull()
		.references(() => tenants.id),
	role: text('role', { enum: ['owner', 'member'] }).notNull(),
	name: text('name').notNull(),
	email: text('email').notNull(),
	emailVerified: boolean('email_verified').notNull(),
	image: text('image'),
	twoFactorEnabled: boolean('two_factor_enabled').notNull(),
	createdAt: at('created_at').notNull(),
	updatedAt: at('updated_at').notNull(),
});

export const session = pgTable('session', {
	id: uuid('id').primaryKey(),
	userId: uuid('user_id').notNull(),
	token: text('token').notNull(),
	expiresAt: at('expires_at').notNull(),
	ipAddress: text('ip_address'),
	userAgent: text('user_agent'),
	createdAt: at('created_at').notNull(),
	updatedAt: at('updated_at').notNull(),
});

export const account = pgTable('account', {
	id: uuid('id').primaryKey(),
	userId: uuid('user_id').notNull(),
	accountId: text('account_id').notNull(),
	providerId: text('provider_id').notNull(),
	password: text('password'),
	accessToken: text('access_token'),
	refreshToken: text('refresh_token'),
	idToken: text('id_token'),
	accessTokenExpiresAt: at('access_token_expires_at'),
	refreshTokenExpiresAt: at('refresh_token_expires_at'),
	scope: text('scope'),
	createdAt: at('created_at').notNull(),
	updatedAt: at('updated_at').notNull(),
});

export const verification = pgTable('verification', {
	id: text('id').primaryKey(),
	identifier: text('identifier').notNull(),
	value: text('value').notNull(),
	expiresAt: at('expires_at').notNull(),
	createdAt: at('created_at').notNull(),
	updatedAt: at('updated_at').notNull(),
});

export const twoFactor = pgTable('two_factor', {
	id: uuid('id').primaryKey(),
	userId: uuid('user_id').notNull(),
	secret: text('secret').notNull(),
	backupCodes: text('backup_codes').notNull(),
	verified: boolean('verified').default(true),
	failedVerificationCount: integer('failed_verification_count').default(0),
	lockedUntil: at('locked_until'),
});

/** What the better-auth adapter is given, keyed by its model names. */
export const authTables = { users, session, account, verification, twoFactor };
