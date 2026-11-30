-- A received option changes one item and its list row in the legacy workspace.
-- Keep other items, summaries and operator edits in place under a version check.
create or replace function public.apply_sourcing_receipt_launch_item(
  p_owner uuid, p_expected timestamptz, p_receipt uuid, p_intake uuid,
  p_barcode text, p_item jsonb, p_summary jsonb
) returns table(updated_at timestamptz)
language plpgsql security invoker
set search_path = public
set statement_timeout = '45s'
as $$
declare
  current_state jsonb;
  item_index integer;
  summary_index integer;
  next_version timestamptz;
  item_id text := p_item->>'id';
begin
  if item_id is null or p_summary->>'id' is distinct from item_id
    or not exists (select 1 from public.commerce_operation_runs r
      where r.operation_type='CHINA_ORDER_COMMITMENT_EVENT'
        and r.source='ops-center-internal-china-receipt' and r.status='SUCCEEDED'
        and r.result_snapshot->>'receiptId'=p_receipt::text
        and r.result_snapshot->>'barcode'=p_barcode
        and r.result_snapshot#>>'{sourcing,intakeId}'=p_intake::text
        and r.result_snapshot#>>'{sourcing,modelNumber}'=p_item->>'modelNumber')
    or (select count(*) from jsonb_array_elements(p_item->'orderOptions') o
        where o->>'sourcingIntakeId'=p_intake::text and o->>'barcode'=p_barcode
          and o->>'receiptId'=p_receipt::text and o->>'lifecycleStatus'='RECEIVED') <> 1
  then raise exception 'SOURCING_RECEIPT_LAUNCH_PROOF_INVALID'; end if;

  select s.state_payload into current_state from public.product_launch_tracker_states s
    where s.owner_id=p_owner and s.updated_at=p_expected for update;
  if not found then return; end if;

  select (n-1)::integer into strict item_index
    from jsonb_array_elements(current_state->'items') with ordinality as entry(value,n)
    where value->>'id'=item_id and value->>'modelNumber'=p_item->>'modelNumber';
  select (n-1)::integer into strict summary_index
    from jsonb_array_elements(current_state#>'{productLaunchListSnapshot,summaries}') with ordinality as entry(value,n)
    where value->>'id'=item_id;
  next_version := greatest(clock_timestamp(), p_expected + interval '1 microsecond');
  current_state := jsonb_set(current_state, array['items',item_index::text], p_item, false);
  current_state := jsonb_set(current_state, array['productLaunchListSnapshot','summaries',summary_index::text], p_summary, false);
  current_state := jsonb_set(current_state, '{productLaunchListSnapshot,generatedAt}', to_jsonb(next_version), false);
  return query update public.product_launch_tracker_states s
    set state_payload=current_state, updated_at=next_version
    where s.owner_id=p_owner and s.updated_at=p_expected returning s.updated_at;
end;
$$;
revoke all on function public.apply_sourcing_receipt_launch_item(uuid,timestamptz,uuid,uuid,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.apply_sourcing_receipt_launch_item(uuid,timestamptz,uuid,uuid,text,jsonb,jsonb) to service_role;
notify pgrst, 'reload schema';
