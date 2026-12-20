create table notifications (
	id uuid primary key,
	tenant_id uuid not null,
	user_id uuid not null,
	type text not null,
	data jsonb not null,
	read_at timestamptz,
	created_at timestamptz not null default now()
);
create index on notifications (tenant_id, user_id, created_at desc);

select protect('notifications');
