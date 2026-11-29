create table public.restock_message_templates (
  owner_id uuid not null,
  name text not null check (length(name) between 1 and 60),
  body text not null check (length(body) between 1 and 450),
  version uuid not null default gen_random_uuid(),
  primary key (owner_id, name)
);
alter table public.restock_message_templates enable row level security;
revoke all on public.restock_message_templates from public, anon, authenticated, service_role;
grant select, insert, update on public.restock_message_templates to service_role;
