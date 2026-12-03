create table public.seo_rotation_market_recoveries (
  owner_id uuid not null,
  goods_key text not null,
  old_link text not null check (old_link ~ '^[0-9]+$'),
  new_link text not null check (new_link ~ '^[0-9]+$'),
  market_key text not null check (market_key ~ '^SMALL_[0-9]+$'),
  market_login text not null check (length(market_login) between 1 and 160),
  market_product text not null check (length(market_product) between 1 and 160),
  profile text not null check (profile in ('도매1','도매2','도매3','도매4','소매1','소매2')),
  bcodes text[] not null check (cardinality(bcodes) between 1 and 100),
  receipt_hash text not null check (receipt_hash ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz not null default now(),
  primary key(owner_id,goods_key,old_link),
  foreign key (owner_id,goods_key) references public.shopling_product_group_registry(owner_id,goods_key)
);
alter table public.seo_rotation_market_recoveries enable row level security;
revoke all on public.seo_rotation_market_recoveries from public,anon,authenticated;
grant select,insert on public.seo_rotation_market_recoveries to service_role;

-- Keep the product/group identity across a replacement on one marketplace account.
-- A historical registration without a launch ID can only match one active product across all of its B-codes.
create view public.seo_rotation_registration_registry with (security_invoker=true) as
with recovered_codes as (
  select distinct h.owner_id,h.goods_key,h.profile,code
  from public.seo_rotation_market_recoveries h cross join lateral unnest(h.bcodes) code
), matches as (
  select h.owner_id,h.goods_key,h.profile,h.code,
         case when count(p.item_id)=1 then min(p.item_id) end as launch_id
  from recovered_codes h
  left join public.product_launch_items p on p.owner_id=h.owner_id and p.archived_at is null
    and (h.code=p.barcode or h.code=any(p.option_barcodes))
  group by h.owner_id,h.goods_key,h.profile,h.code
), recovered as (
  select owner_id,goods_key,profile,case when count(launch_id)=count(*) and count(distinct launch_id)=1
     then min(launch_id) end as launch_id
  from matches group by owner_id,goods_key,profile
)
select r.owner_id,r.goods_key,coalesce(nullif(r.launch_item_id,''),h.launch_id,'') as launch_item_id,
       r.model_number,r.product_group_key,r.product_group_label,r.shopling_status,r.registered_at,r.first_seen_at,r.updated_at,
       (h.goods_key is not null) as market_recovered
from public.shopling_product_group_registry r
left join recovered h on h.owner_id=r.owner_id and h.goods_key=r.goods_key and h.profile=r.product_group_label;
revoke all on public.seo_rotation_registration_registry from public,anon,authenticated;
grant select on public.seo_rotation_registration_registry to service_role;


create view public.seo_rotation_registration_owners with (security_invoker=true) as
select owner_id from public.shopling_product_group_registry where shopling_status='success'
union select owner_id from public.seo_rotation_market_recoveries;
revoke all on public.seo_rotation_registration_owners from public,anon,authenticated;
grant select on public.seo_rotation_registration_owners to service_role;
