-- The tables better-auth reads and writes, with our uuid ids and timestamptz. They are not tenant-scoped:
-- a sign-in looks up the account before any tenant is known, as the old `users` lookup did.
-- Regenerate the shape with `npx @better-auth/cli generate` when upgrading better-auth, then diff.
create table session (
	id uuid primary key,
	user_id uuid not null references users on delete cascade,
	token text not null unique,
	expires_at timestamptz not null,
	ip_address text,
	user_agent text,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);
create index on session (user_id);

-- One row per way of signing in: `credential` holds the password hash, `google` holds the Google link.
create table account (
	id uuid primary key,
	user_id uuid not null references users on delete cascade,
	account_id text not null,
	provider_id text not null,
	password text,
	access_token text,
	refresh_token text,
	id_token text,
	access_token_expires_at timestamptz,
	refresh_token_expires_at timestamptz,
	scope text,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);
create index on account (user_id);

-- Short-lived proofs: email verification links, reset tokens, one-time codes.
-- `id` is text: the library files some proofs (a half-finished two-factor sign-in) under a random string.
create table verification (
	id text primary key,
	identifier text not null,
	value text not null,
	expires_at timestamptz not null,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);
create index on verification (identifier);

create table two_factor (
	id uuid primary key,
	user_id uuid not null references users on delete cascade,
	secret text not null,
	backup_codes text not null,
	verified boolean default true,
	failed_verification_count integer default 0,
	locked_until timestamptz
);
create index on two_factor (user_id);

grant select, delete on session, verification to worker;
