begin;
alter table public.partner_catalog_members
  add column saurus_id uuid,
  add column requested boolean not null default false,
  add constraint partner_request_pending check (not requested or
    (not active and invite_hash is null and password_hash is null));
create unique index partner_saurus_identity on public.partner_catalog_members(owner_id,saurus_id)
  where saurus_id is not null;
create index partner_catalog_pending on public.partner_catalog_members(owner_id,requested desc,created_at desc);

-- The browser keeps a separate, host-only proof. An exchange is consumed by one
-- atomic DELETE with both the browser proof and a short-lived, independent code.
create table public.partner_catalog_handoffs(
  challenge text primary key check(challenge ~ '^[0-9a-f]{64}$'),
  owner_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  digest text unique check(digest ~ '^[0-9a-f]{64}$'),
  email text check(email=lower(trim(email)) and length(email) between 5 and 254),
  saurus_id uuid,
  check ((digest is null)=(email is null) and (digest is null)=(saurus_id is null))
);
create index partner_catalog_handoff_expiration on public.partner_catalog_handoffs(expires_at);
alter table public.partner_catalog_handoffs enable row level security;
revoke all on public.partner_catalog_handoffs from public,anon,authenticated;
grant select,insert,update,delete on public.partner_catalog_handoffs to service_role;
commit;
