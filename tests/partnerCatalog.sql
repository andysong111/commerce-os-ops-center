-- Only run on a new disposable test cluster.
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key);
create table public.ops_dispatch_tasks (
  task_key text primary key, route_path text check (route_path like '/api/cron/%'),
  workload_class text check (workload_class in ('critical','operational','diagnostic','maintenance')),
  priority integer check (priority between 1 and 1000), enabled boolean,
  normal_interval_seconds integer check (normal_interval_seconds between 60 and 2592000),
  busy_interval_seconds integer check (busy_interval_seconds between 60 and 2592000),
  recovery_interval_seconds integer check (recovery_interval_seconds between 60 and 2592000),
  timeout_seconds integer check (timeout_seconds between 15 and 300), updated_at timestamptz default now()
);
\ir ../supabase/migrations/20260918084500_stage8_dispatcher_maintenance_priority_guard.sql
\ir ../supabase/migrations/20261228090000_partner_catalog.sql
\ir ../supabase/migrations/20261228133000_partner_catalog_signup.sql
insert into auth.users values ('11111111-1111-4111-8111-111111111111');
do $$
declare
  t text;
  p text;
begin
  if not exists (select 1 from public.ops_dispatch_tasks where task_key='partner-catalog-refresh'
    and workload_class='operational' and priority>140 and priority<200 and enabled=false)
    then raise exception 'Partner catalog must start disabled behind inventory and order processing'; end if;
  foreach t in array array['partner_catalog_state','partner_catalog_access','partner_catalog_documents','partner_catalog_members','partner_login_windows','partner_catalog_handoffs'] loop
    if not (select relrowsecurity from pg_class where oid=t::regclass) then raise exception 'Missing RLS on %',t; end if;
    foreach p in array array['SELECT','INSERT','UPDATE','DELETE'] loop
      if has_table_privilege('anon',t,p) or has_table_privilege('authenticated',t,p)
        or not has_table_privilege('service_role',t,p)
        then raise exception 'Permission error on %.%',t,p; end if;
    end loop;
  end loop;
  if has_function_privilege('anon','public.partner_login_limit(text,integer)','execute')
    or has_function_privilege('authenticated','public.partner_login_limit(text,integer)','execute') then
    raise exception 'Permission error on rate limiter';
  end if;
end $$;
set role service_role;
insert into public.partner_catalog_state(owner_id) values ('11111111-1111-4111-8111-111111111111');
insert into public.partner_catalog_members(owner_id,email)
values ('11111111-1111-4111-8111-111111111111','reader@example.org');
insert into public.partner_catalog_access(owner_id,member_id,revision,token_hash,expires_at)
select owner_id,id,revision,repeat('a',64),now()+interval '1 day' from public.partner_catalog_members;
insert into public.partner_catalog_documents(owner_id,model,kind,number)
values ('11111111-1111-4111-8111-111111111111','AAA100','KC','DEMO');
do $$
begin
  if exists(select 1 from partner_catalog_documents where visible) then raise exception 'Unexpected publication'; end if;
  if not public.partner_login_limit(repeat('e',64),1) then raise exception 'First attempt rejected'; end if;
  if public.partner_login_limit(repeat('e',64),1) then raise exception 'Limit not enforced'; end if;
  insert into partner_catalog_handoffs(challenge, owner_id, expires_at)
    select repeat('1',64),owner_id,now()+interval '30 minutes' from partner_catalog_members;
  begin
    update partner_catalog_handoffs set digest=repeat('2',64);
    raise exception 'Incomplete identity accepted';
  exception when check_violation then null;
  end;
  begin
    update partner_catalog_members set requested=true where active;
    raise exception 'Pending account already active';
  exception when check_violation then null;
  end;
  begin
    insert into partner_catalog_documents(owner_id, model,kind)
    values ('11111111-1111-4111-8111-111111111111','AAA101','KC');
    raise exception 'Empty proof accepted';
  exception when check_violation then null;
  end;
end $$;
