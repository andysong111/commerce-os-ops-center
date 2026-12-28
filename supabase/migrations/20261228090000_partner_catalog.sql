-- Partner requests always go through the server. A partner link is never a Supabase credential.
begin;
create table public.partner_catalog_state (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  work jsonb,
  progress jsonb,
  models jsonb not null default '[]'::jsonb,
  published jsonb,
  updated_at timestamptz not null default now()
);
create table public.partner_catalog_members (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  email text not null check (email=lower(trim(email)) and length(email) between 5 and 254),
  active boolean not null default true,
  revision uuid not null default gen_random_uuid(),
  invite_hash text unique check (invite_hash ~ '^[a-f0-9]{64} (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  model text not null check (model ~ '^([A-Z]{2,8}[0-9]{2,8}(-[0-9]+)?|LEGACY-B[A-Z]{2}[0-9]+-[0-9]+)$'),
  kind text not null check (kind in ('식검','KC','기타')),
  number text not null default '' check (length(number) <= 120),
  visible boolean not null default false,
  mime text check (mime in ('application/pdf','image/png','image/jpeg','image/webp')),
  payload text check (octet_length(payload) <= 2796204),
  created_at timestamptz not null default now(),
  check ((mime is null) = (payload is null)),
  check (length(trim(number)) > 0 or length(payload) > 0 and payload is not null)
);
create index partner_catalog_model on public.partner_catalog_documents(owner_id,model);
alter table public.partner_catalog_state enable row level security;
alter table public.partner_catalog_access enable row level security;
alter table public.partner_catalog_documents enable row level security;
revoke all on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents from public, anon, authenticated;
grant select, insert, update, delete on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents to service_role;
-- Opt in from the owner UI. Keep the existing dispatcher and its backoff policy.
insert into public.ops_dispatch_tasks (
  task_key, route_path, workload_class, priority, enabled,
  normal_interval_seconds, busy_interval_seconds, recovery_interval_seconds, timeout_seconds
) values (
  'partner-catalog-refresh', '/api/cron/partner-catalog-refresh', 'maintenance', 280, false,
  86400, 120, 21600, 290
) on conflict (task_key) do nothing;
commit;),
  invite_until timestamptz,
  password_hash text,
  last_check timestamptz not null default 'epoch',
  created_at timestamptz not null default now(),
  unique(owner_id,email),
  unique(owner_id,id),
  check ((invite_hash is null)=(invite_until is null)),
  check (invite_hash is null or password_hash is null)
);
create table public.partner_catalog_access (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64} (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  model text not null check (model ~ '^([A-Z]{2,8}[0-9]{2,8}(-[0-9]+)?|LEGACY-B[A-Z]{2}[0-9]+-[0-9]+)$'),
  kind text not null check (kind in ('식검','KC','기타')),
  number text not null default '' check (length(number) <= 120),
  visible boolean not null default false,
  mime text check (mime in ('application/pdf','image/png','image/jpeg','image/webp')),
  payload text check (octet_length(payload) <= 2796204),
  created_at timestamptz not null default now(),
  check ((mime is null) = (payload is null)),
  check (length(trim(number)) > 0 or length(payload) > 0 and payload is not null)
);
create index partner_catalog_model on public.partner_catalog_documents(owner_id,model);
alter table public.partner_catalog_state enable row level security;
alter table public.partner_catalog_access enable row level security;
alter table public.partner_catalog_documents enable row level security;
revoke all on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents from public, anon, authenticated;
grant select, insert, update, delete on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents to service_role;
-- Opt in from the owner UI. Keep the existing dispatcher and its backoff policy.
insert into public.ops_dispatch_tasks (
  task_key, route_path, workload_class, priority, enabled,
  normal_interval_seconds, busy_interval_seconds, recovery_interval_seconds, timeout_seconds
) values (
  'partner-catalog-refresh', '/api/cron/partner-catalog-refresh', 'maintenance', 280, false,
  86400, 120, 21600, 290
) on conflict (task_key) do nothing;
commit;),
  owner_id uuid not null,
  member_id uuid not null,
  revision uuid not null,
  expires_at timestamptz not null,
  foreign key (owner_id,member_id) references public.partner_catalog_members(owner_id,id) on delete cascade
);
create index partner_access_member on public.partner_catalog_access (owner_id,member_id);
create index partner_access_expiry on public.partner_catalog_access(expires_at);
create table public.partner_login_windows (
  bucket text primary key,
  attempts integer not null,
  reset_at timestamptz not null
);
create index partner_window_expiry on public.partner_login_windows(reset_at);
create function public.partner_login_limit(p_bucket text,p_limit integer)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  used integer;
begin
  if p_bucket !~ '^[0-9a-f]{64} (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  model text not null check (model ~ '^([A-Z]{2,8}[0-9]{2,8}(-[0-9]+)?|LEGACY-B[A-Z]{2}[0-9]+-[0-9]+)$'),
  kind text not null check (kind in ('식검','KC','기타')),
  number text not null default '' check (length(number) <= 120),
  visible boolean not null default false,
  mime text check (mime in ('application/pdf','image/png','image/jpeg','image/webp')),
  payload text check (octet_length(payload) <= 2796204),
  created_at timestamptz not null default now(),
  check ((mime is null) = (payload is null)),
  check (length(trim(number)) > 0 or length(payload) > 0 and payload is not null)
);
create index partner_catalog_model on public.partner_catalog_documents(owner_id,model);
alter table public.partner_catalog_state enable row level security;
alter table public.partner_catalog_access enable row level security;
alter table public.partner_catalog_documents enable row level security;
revoke all on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents from public, anon, authenticated;
grant select, insert, update, delete on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents to service_role;
-- Opt in from the owner UI. Keep the existing dispatcher and its backoff policy.
insert into public.ops_dispatch_tasks (
  task_key, route_path, workload_class, priority, enabled,
  normal_interval_seconds, busy_interval_seconds, recovery_interval_seconds, timeout_seconds
) values (
  'partner-catalog-refresh', '/api/cron/partner-catalog-refresh', 'maintenance', 280, false,
  86400, 120, 21600, 290
) on conflict (task_key) do nothing;
commit; or p_limit not between 1 and 120 then return false; end if;
  delete from public.partner_login_windows where reset_at<=now();
  delete from public.partner_catalog_access where expires_at<=now();
  insert into public.partner_login_windows as w(bucket,attempts,reset_at)
    values (p_bucket,1,now()+interval '10 minutes')
    on conflict (bucket) do update set attempts=least(121,w.attempts+1)
    returning attempts into used;
  return used<=p_limit;
end;
$$;
alter table public.partner_catalog_members enable row level security;
alter table public.partner_login_windows enable row level security;
revoke all on public.partner_catalog_members,public.partner_login_windows from public,anon,authenticated;
grant select,insert,update,delete on public.partner_catalog_members,public.partner_login_windows to service_role;
revoke all on function public.partner_login_limit(text,integer) from public,anon,authenticated;
grant execute on function public.partner_login_limit(text,integer) to service_role;
create table public.partner_catalog_documents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  model text not null check (model ~ '^([A-Z]{2,8}[0-9]{2,8}(-[0-9]+)?|LEGACY-B[A-Z]{2}[0-9]+-[0-9]+)$'),
  kind text not null check (kind in ('식검','KC','기타')),
  number text not null default '' check (length(number) <= 120),
  visible boolean not null default false,
  mime text check (mime in ('application/pdf','image/png','image/jpeg','image/webp')),
  payload text check (octet_length(payload) <= 2796204),
  created_at timestamptz not null default now(),
  check ((mime is null) = (payload is null)),
  check (length(trim(number)) > 0 or length(payload) > 0 and payload is not null)
);
create index partner_catalog_model on public.partner_catalog_documents(owner_id,model);
alter table public.partner_catalog_state enable row level security;
alter table public.partner_catalog_access enable row level security;
alter table public.partner_catalog_documents enable row level security;
revoke all on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents from public, anon, authenticated;
grant select, insert, update, delete on public.partner_catalog_state, public.partner_catalog_access, public.partner_catalog_documents to service_role;
-- Opt in from the owner UI. Keep the existing dispatcher and its backoff policy.
insert into public.ops_dispatch_tasks (
  task_key, route_path, workload_class, priority, enabled,
  normal_interval_seconds, busy_interval_seconds, recovery_interval_seconds, timeout_seconds
) values (
  'partner-catalog-refresh', '/api/cron/partner-catalog-refresh', 'maintenance', 280, false,
  86400, 120, 21600, 290
) on conflict (task_key) do nothing;
commit;
