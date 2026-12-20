create table tenants (id uuid primary key, name text not null, created_at timestamptz not null default now());

-- A user is better-auth's `user` model (see 002_auth.sql for the rest), plus the two things only we know:
-- which tenant they belong to and what they may do there. Credentials, sessions and 2FA are its tables.
create table users (
	id uuid primary key,
	tenant_id uuid not null references tenants,
	role text not null check (role in ('owner', 'member')),
	name text not null,
	email text not null unique,
	email_verified boolean not null default false,
	image text,
	two_factor_enabled boolean not null default false,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);

create table outbox (
	id uuid primary key default uuidv7(),
	tenant_id uuid not null,
	type text not null,
	payload jsonb not null,
	traceparent text,
	occurred_at timestamptz not null default now(),
	processed_at timestamptz
);
create index on outbox (id) where processed_at is null;

create table inbox (
	consumer text not null,
	message_id text not null,
	tenant_id uuid not null,
	received_at timestamptz not null default now(),
	primary key (consumer, tenant_id, message_id)
);

create table jobs (
	id uuid primary key default uuidv7(),
	tenant_id uuid not null,
	type text not null,
	payload jsonb not null,
	attempts integer not null default 0,
	run_at timestamptz not null default now(),
	failed_at timestamptz,
	last_error text
);
create index on jobs (run_at) where failed_at is null;

create table flags (
	tenant_id uuid not null,
	name text not null,
	enabled boolean not null,
	primary key (tenant_id, name)
);

create table idempotency_keys (
	tenant_id uuid not null,
	key text not null,
	fingerprint text not null,
	status integer,
	content_type text,
	body text,
	locked_at timestamptz not null default now(),
	primary key (tenant_id, key)
);

create table audit_log (
	id uuid primary key default uuidv7(),
	tenant_id uuid not null,
	user_id uuid,
	table_name text not null,
	row_id text,
	action text not null,
	at timestamptz not null default now()
);
create index on audit_log (tenant_id, id desc);

-- The trail is written by the database, so no code path can skip it.
create function audit() returns trigger language plpgsql security definer set search_path = public as $$
declare changed jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
begin
	insert into audit_log (tenant_id, user_id, table_name, row_id, action)
	values ((changed ->> 'tenant_id')::uuid, nullif(current_setting('app.user_id', true), '')::uuid,
		tg_table_name, coalesce(changed ->> 'id', changed ->> 'name'), lower(tg_op));
	return null;
end $$;

-- Every tenant-owned table gets the same two things, so they are written once.
create function protect(t regclass) returns void language plpgsql as $$
begin
	execute format('alter table %s enable row level security', t);
	execute format('alter table %s force row level security', t);
	execute format(
		'create policy tenant on %s to app using (tenant_id = nullif(current_setting(''app.tenant_id'', true), '''')::uuid)', t);
end $$;

create function audited(t regclass) returns void language plpgsql as $$
begin
	execute format('create trigger audit after insert or update or delete on %s for each row execute function audit()', t);
end $$;

-- `app` serves requests and sees one tenant at a time. `worker` only moves queued work, across tenants.
-- Neither owns a table, so row-level security binds both. The migrator sets their passwords.
do $$
begin
	if not exists (select from pg_roles where rolname = 'app') then create role app login; end if;
	if not exists (select from pg_roles where rolname = 'worker') then create role worker login; end if;
end $$;
grant usage on schema public to app, worker;
grant select, insert, update, delete on all tables in schema public to app;
-- Tables made by later migrations are granted to `app` too.
alter default privileges in schema public grant select, insert, update, delete on tables to app;
revoke all on migrations from app;
revoke insert, update, delete on audit_log from app;
grant select, update, delete on outbox, jobs to worker;
grant select, delete on inbox, idempotency_keys to worker;

select protect('outbox');
select protect('inbox');
select protect('jobs');
select protect('flags');
select protect('idempotency_keys');
select protect('audit_log');
create policy worker on outbox to worker using (true);
create policy worker on jobs to worker using (true);
create policy worker on inbox to worker using (true);
create policy worker on idempotency_keys to worker using (true);
-- The trigger function runs as the owner, which forced row-level security would otherwise refuse.
create policy trail on audit_log for insert to current_user with check (true);
select audited('flags');
