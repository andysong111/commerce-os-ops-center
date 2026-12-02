create table public.bcode_sales_claims_months (
  account_key text not null,
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  started_at timestamptz not null,
  report jsonb not null check (
    jsonb_typeof(report) = 'object' and report ?& array['schema','month','through','quality','days']
    and report->>'month' = month
  ),
  primary key (account_key, month)
);
alter table public.bcode_sales_claims_months enable row level security;
revoke all on public.bcode_sales_claims_months from public, anon, authenticated, service_role;
grant select, insert, update on public.bcode_sales_claims_months to service_role;

-- Preserve the newer collection and prevent an upstream retention gap from erasing history.
create function public.save_bcode_sales_claims_month(p_account text, p_month text, p_started_at timestamptz, p_report jsonb)
returns void language sql security invoker set search_path = '' as $$
  insert into public.bcode_sales_claims_months as archived (account_key, month, started_at, report)
  values (p_account, p_month, p_started_at, p_report)
  on conflict (account_key, month) do update
    set started_at = excluded.started_at, report = excluded.report
  where archived.started_at < excluded.started_at
    and archived.report->>'through' <= excluded.report->>'through'
    and (archived.report#>>'{quality,ordersRead}')::integer <= (excluded.report#>>'{quality,ordersRead}')::integer
    and (archived.report#>>'{quality,claimsRead}')::integer <= (excluded.report#>>'{quality,claimsRead}')::integer;
$$;
revoke all on function public.save_bcode_sales_claims_month(text,text,timestamptz,jsonb) from public, anon, authenticated;
grant execute on function public.save_bcode_sales_claims_month(text,text,timestamptz,jsonb) to service_role;
