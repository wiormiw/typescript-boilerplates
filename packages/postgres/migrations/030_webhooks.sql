create table webhook_endpoints (
	id uuid primary key,
	tenant_id uuid not null,
	url text not null,
	secret text not null,
	event_types jsonb not null
);

select protect('webhook_endpoints');
select audited('webhook_endpoints');
