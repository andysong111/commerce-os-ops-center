create table public.commerce_bcode_fixed_selling_costs (
  barcode text primary key check (barcode ~ '^B[A-Z]{2}[0-9]+-[0-9]+$'),
  unit_cost_krw integer not null check (unit_cost_krw between 1 and 50000000),
  product_name text not null,
  revision uuid not null default gen_random_uuid()
);
alter table public.commerce_bcode_fixed_selling_costs enable row level security;
revoke all on public.commerce_bcode_fixed_selling_costs from public, anon, authenticated;
grant select, insert, update, delete on public.commerce_bcode_fixed_selling_costs to service_role;

-- Preserve the underlying decision when a shared listing is protected by multiple options.
alter table public.commerce_monthly_price_items
  add column fixed_price_codes text[] not null default '{}',
  add column before_fixed_price jsonb;

create function public.apply_monthly_fixed_selling_cost() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
declare codes text[];
begin
  -- A new run and an operator edit must agree on which policy is in force.
  if tg_op = 'INSERT' then perform pg_advisory_xact_lock_shared(671025342); end if;
  select coalesce(array_agg(p.barcode order by p.barcode), '{}'::text[]) into codes
    from public.commerce_bcode_fixed_selling_costs p where new.candidate->'options' @> jsonb_build_array(jsonb_build_object('barcode',p.barcode));
  if cardinality(codes) > 0 then
    if new.before_fixed_price is null then
      new.before_fixed_price := jsonb_build_object('state',new.state,'error',new.error_code);
    end if;
    new.state := 'HELD'; new.error_code := 'MONTHLY_PRICE_FIXED_COST_KEEP'; new.plan := null;
  elsif new.before_fixed_price is not null then
    if new.before_fixed_price->>'state' in ('HELD','BLOCKED') then
      new.state := new.before_fixed_price->>'state'; new.error_code := new.before_fixed_price->>'error';
      -- A previous HELD decision may have depended on an old plan. Reobserve before using it.
      if new.state = 'HELD' and new.error_code is null then new.state := 'QUEUED'; end if;
    else
      new.state := 'QUEUED'; new.error_code := null;
    end if;
    new.before_fixed_price := null; new.plan := null;
  end if;
  new.fixed_price_codes := codes;
  return new;
end $$;
create trigger commerce_price_lock_on_seed before insert or update of fixed_price_codes on public.commerce_monthly_price_items
for each row execute function public.apply_monthly_fixed_selling_cost();

create function public.set_bcode_fixed_selling_cost(p_barcode text, p_name text, p_cost integer, p_remove boolean, p_revision uuid)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare saved public.commerce_bcode_fixed_selling_costs;
begin
  perform pg_advisory_xact_lock(671025342);
  select * into saved from public.commerce_bcode_fixed_selling_costs where barcode = p_barcode;
  if saved.revision is distinct from p_revision then raise exception 'FIXED_COST_CHANGED'; end if;
  -- Lock target items before inspecting their leases, including rows still owned by an older Ops tab.
  perform id from public.commerce_monthly_price_items where candidate->'options' @> jsonb_build_array(jsonb_build_object('barcode',p_barcode))
    and state <> 'TRANSMITTED' order by id for update;
  if exists (select 1 from public.commerce_monthly_price_items where candidate->'options' @> jsonb_build_array(jsonb_build_object('barcode',p_barcode))
    and state <> 'TRANSMITTED' and (claim_until > now() or write_index > 0 or transmission is not null or state in ('WRITING','RESENDING','UNCERTAIN'))) then
    raise exception 'FIXED_COST_PRICE_JOB_ACTIVE';
  end if;
  if p_remove then
    delete from public.commerce_bcode_fixed_selling_costs where barcode = p_barcode;
  else
    insert into public.commerce_bcode_fixed_selling_costs(barcode,product_name,unit_cost_krw) values (p_barcode,p_name,p_cost)
      on conflict(barcode) do update set product_name=excluded.product_name,unit_cost_krw=excluded.unit_cost_krw,revision=gen_random_uuid();
  end if;
  update public.commerce_monthly_price_items set fixed_price_codes=fixed_price_codes, updated_at=now()
    where candidate->'options' @> jsonb_build_array(jsonb_build_object('barcode',p_barcode)) and state <> 'TRANSMITTED';
end $$;
revoke all on function public.apply_monthly_fixed_selling_cost(), public.set_bcode_fixed_selling_cost(text,text,integer,boolean,uuid) from public, anon, authenticated;
grant execute on function public.apply_monthly_fixed_selling_cost(), public.set_bcode_fixed_selling_cost(text,text,integer,boolean,uuid) to service_role;
