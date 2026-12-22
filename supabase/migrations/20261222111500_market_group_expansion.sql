-- Add Onchannel to wholesale1 for new dispatches. Preserve prior rows and reservations.
alter table public.seo_title_ledgers alter column target_inventory_count set default 150;
alter table public.seo_title_dispatches
  alter column requested_title_count set default 30,
  drop constraint if exists seo_title_dispatches_requested_title_count_check,
  add constraint seo_title_dispatches_requested_title_count_check check (requested_title_count between 1 and 1500);

create or replace view public.seo_title_ledger_inventory_stats
with (security_invoker = true)
as
select
  l.ledger_id,
  l.owner_id,
  l.ledger_key,
  l.launch_item_id,
  l.tracker_row_number,
  l.model_number,
  l.source_url,
  l.offer_id,
  l.model_name,
  l.model_name_source,
  l.common_search_keywords,
  l.common_search_line,
  l.engine_revision,
  l.target_inventory_count,
  l.status,
  l.last_generated_at,
  l.created_at,
  l.updated_at,
  count(i.title_id)::integer as total_count,
  count(i.title_id) filter (where i.status = 'available')::integer as available_count,
  count(i.title_id) filter (where i.status = 'reserved')::integer as reserved_count,
  count(i.title_id) filter (where i.status = 'used')::integer as used_count,
  count(i.title_id) filter (where i.status = 'review')::integer as review_count,
  count(i.title_id) filter (where i.status = 'rejected')::integer as rejected_count,
  count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매1')::integer as available_wholesale1,
  count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매2')::integer as available_wholesale2,
  count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매3')::integer as available_wholesale3,
  count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매4')::integer as available_wholesale4,
  count(i.title_id) filter (where i.status = 'available' and i.product_group = '소매1')::integer as available_retail1,
  count(i.title_id) filter (where i.status = 'available' and i.product_group = '소매2')::integer as available_retail2,
  least(
    (count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매1') / 6)::integer,
    (count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매2') / 3)::integer,
    (count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매3') / 3)::integer,
    (count(i.title_id) filter (where i.status = 'available' and i.product_group = '도매4') / 1)::integer,
    (count(i.title_id) filter (where i.status = 'available' and i.product_group = '소매1') / 12)::integer,
    (count(i.title_id) filter (where i.status = 'available' and i.product_group = '소매2') / 5)::integer
  ) as full_market_rounds_available,
  greatest(
    l.target_inventory_count - count(i.title_id) filter (where i.status in ('available','reserved')),
    0
  )::integer as replenishment_needed_count,
  (select count(*)::integer from public.seo_title_dispatches d where d.ledger_id = l.ledger_id and d.owner_id = l.owner_id) as dispatch_count
from public.seo_title_ledgers l
left join public.seo_title_inventory i
  on i.ledger_id = l.ledger_id and i.owner_id = l.owner_id
group by l.ledger_id;

create or replace function public.ingest_seo_market_account_capacities(
  p_owner_id uuid,
  p_snapshot_id uuid,
  p_observed_at timestamptz,
  p_source text,
  p_observations jsonb
) returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_updated integer := 0;
begin
  if p_owner_id is null or p_snapshot_id is null or p_observed_at is null then
    raise exception 'capacity_readback_identity_required';
  end if;
  if p_source is distinct from 'shopling-market-capacity-readback-v1' then
    raise exception 'capacity_readback_source_invalid';
  end if;
  if p_observed_at < clock_timestamp() - interval '24 hours'
     or p_observed_at > clock_timestamp() + interval '5 minutes' then
    raise exception 'capacity_readback_time_invalid';
  end if;
  if p_observations is null
     or jsonb_typeof(p_observations) is distinct from 'array' then
    raise exception 'capacity_readback_requires_market_account_array';
  end if;
  if jsonb_array_length(p_observations) <> 30 then
    raise exception 'capacity_readback_requires_all_market_accounts';
  end if;

  insert into public.seo_market_account_capacities (
    owner_id,
    snapshot_id,
    market_account_key,
    market_code,
    market_name,
    account_label,
    maximum_listing_count,
    active_listing_count,
    in_flight_count,
    observation_status,
    observed_at,
    source,
    evidence,
    updated_at
  )
  select
    p_owner_id,
    p_snapshot_id,
    row.market_account_key,
    row.market_code,
    row.market_name,
    row.account_label,
    row.maximum_listing_count,
    row.active_listing_count,
    row.in_flight_count,
    row.observation_status,
    p_observed_at,
    left(coalesce(p_source, ''), 120),
    jsonb_build_object(
      'snapshotId', p_snapshot_id,
      'collectorMessage', left(coalesce(row.collector_message, ''), 300)
    ),
    now()
  from jsonb_to_recordset(p_observations) as row(
    market_account_key text,
    market_code text,
    market_name text,
    account_label text,
    maximum_listing_count integer,
    active_listing_count integer,
    in_flight_count integer,
    observation_status text,
    collector_message text
  )
  on conflict (owner_id, market_account_key) do update set
    snapshot_id = excluded.snapshot_id,
    market_code = excluded.market_code,
    market_name = excluded.market_name,
    account_label = excluded.account_label,
    maximum_listing_count = excluded.maximum_listing_count,
    active_listing_count = excluded.active_listing_count,
    in_flight_count = excluded.in_flight_count,
    observation_status = excluded.observation_status,
    observed_at = excluded.observed_at,
    source = excluded.source,
    evidence = excluded.evidence,
    updated_at = now()
  where public.seo_market_account_capacities.observed_at is null
     or excluded.observed_at >= public.seo_market_account_capacities.observed_at;

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke all on function public.ingest_seo_market_account_capacities(uuid, uuid, timestamptz, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.ingest_seo_market_account_capacities(uuid, uuid, timestamptz, text, jsonb)
  to service_role;
