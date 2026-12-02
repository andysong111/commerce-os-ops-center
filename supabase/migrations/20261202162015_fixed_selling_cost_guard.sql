alter table public.commerce_bcode_fixed_selling_costs
  drop constraint commerce_bcode_fixed_selling_costs_barcode_check,
  add check (barcode ~ '^B[A-Z]{1,2}[0-9]+-[0-9]+$'),
  drop constraint commerce_bcode_fixed_selling_costs_unit_cost_krw_check,
  add check (unit_cost_krw > 0);

-- An expired worker cannot restore an older plan after the operator pins or unpins a code.
create function public.clear_fixed_selling_cost_lease() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  new.claim_token := null;
  new.claim_until := null;
  return new;
end $$;
create trigger clear_fixed_selling_cost_lease before update of fixed_price_codes
on public.commerce_monthly_price_items for each row execute function public.clear_fixed_selling_cost_lease();
revoke all on function public.clear_fixed_selling_cost_lease() from public, anon, authenticated;
grant execute on function public.clear_fixed_selling_cost_lease() to service_role;
alter table public.commerce_monthly_price_items add constraint monthly_price_fixed_state
  check (cardinality(fixed_price_codes) = 0 or (state = 'HELD' and plan is null and write_index = 0 and transmission is null));
