create table invoices (
	id uuid primary key,
	tenant_id uuid not null,
	period text not null,
	plan text not null,
	total_cents bigint not null check (total_cents >= 0),
	status text not null check (status in ('open', 'paid')),
	unique (tenant_id, period, plan)
);

select protect('invoices');
select audited('invoices');
