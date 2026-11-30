-- A line with no receipt cannot contribute a stock change. Retain its complete
-- order history once it has a receipt so legacy cumulative quantities still work.
create or replace view public.inventory_received_order_history
with (security_invoker = true) as
with lines as (
  select source_event_id, started_at, operation_type, status,
    jsonb_build_object('barcode',input_snapshot->>'barcode','sourceSystem',input_snapshot->>'sourceSystem',
      'sourceLineId',input_snapshot->>'sourceLineId','occurredAt',input_snapshot->>'occurredAt',
      'status',input_snapshot->>'status','requestedQuantity',input_snapshot->>'requestedQuantity',
      'orderedQuantity',input_snapshot->>'orderedQuantity','receivedQuantity',input_snapshot->>'receivedQuantity') as input_snapshot,
    jsonb_build_object('pricingVoucherHash',result_snapshot->>'pricingVoucherHash','receivedNow',result_snapshot->>'receivedNow') as result_snapshot,
    bool_or(upper(trim(input_snapshot->>'status'))='RECEIVED' or
      coalesce(trim(input_snapshot->>'receivedQuantity'),'') not in ('','0')) over (
      partition by trim(normalize(input_snapshot->>'sourceSystem', NFKC)),trim(normalize(input_snapshot->>'sourceLineId', NFKC))
    ) as has_receipt
  from public.commerce_operation_runs where operation_type='CHINA_ORDER_COMMITMENT_EVENT' and status='SUCCEEDED'
)
select source_event_id,started_at,operation_type,status,input_snapshot,result_snapshot from lines where has_receipt;
revoke all on public.inventory_received_order_history from public, anon, authenticated;
grant select on public.inventory_received_order_history to service_role;
notify pgrst, 'reload schema';
