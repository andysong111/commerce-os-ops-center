-- Disposable PostgreSQL database with the Supabase roles and analytics migration installed.
begin;
set local role service_role;
select public.save_bcode_sales_claims_month('t','2024-02','2024-03-01',
  '{"schema":"v1","month":"2024-02","through":"2024-02-29","quality":{"ordersRead":3,"claimsRead":2},"days":[]}');
select public.save_bcode_sales_claims_month('t','2024-02','2024-02-28',
  '{"schema":"v1","month":"2024-02","through":"2024-02-28","quality":{"ordersRead":4,"claimsRead":2},"days":[]}');
select public.save_bcode_sales_claims_month('t','2024-02','2024-03-02',
  '{"schema":"v1","month":"2024-02","through":"2024-02-29","quality":{"ordersRead":0,"claimsRead":0},"days":[]}');
do $$ begin
  if (select report#>>'{quality,ordersRead}' from public.bcode_sales_claims_months where account_key='t') <> '3' then raise exception 'stale or empty overwrite'; end if;
  if has_table_privilege('anon','public.bcode_sales_claims_months','select') or has_table_privilege('authenticated','public.bcode_sales_claims_months','select') or has_function_privilege('anon','public.save_bcode_sales_claims_month(text,text,timestamptz,jsonb)','execute') then raise exception 'public access'; end if;
end $$;
rollback;
