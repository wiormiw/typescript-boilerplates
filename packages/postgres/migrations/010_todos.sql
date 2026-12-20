create table todo_lists (
	id uuid primary key,
	tenant_id uuid not null,
	owner_id uuid not null,
	title text not null,
	version integer not null,
	created_at timestamptz not null default now()
);
create index on todo_lists (tenant_id, created_at desc, id);

create table todo_items (
	id uuid primary key,
	tenant_id uuid not null,
	list_id uuid not null references todo_lists on delete cascade,
	position integer not null,
	title text not null,
	completed_at timestamptz
);
create index on todo_items (list_id);

select protect('todo_lists');
select protect('todo_items');
select audited('todo_lists');
select audited('todo_items');
