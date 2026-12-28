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
create table public.partner_catalog_access (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null,
  last_check timestamptz not null default 'epoch'
);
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
