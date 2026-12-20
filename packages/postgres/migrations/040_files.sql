create table files (
	id uuid primary key,
	tenant_id uuid not null,
	name text not null,
	content_type text not null,
	size integer not null
);

select protect('files');
select audited('files');
