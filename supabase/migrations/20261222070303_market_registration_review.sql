-- Only reports received after installation carry review evidence. Never reopen a prior send.
alter table public.shopling_market_pipeline_ledger
  add column if not exists registration_review jsonb;

create index if not exists shopling_registration_review_pending
  on public.shopling_market_pipeline_ledger (owner_id, completed_at)
  where registration_review->>'state' = 'category_pending';

create or replace function public.record_shopling_registration_review(
  p_owner uuid, p_run_id text, p_goods_key text, p_group text, p_partner text,
  p_outcome text, p_reason_code text, p_message text, p_review jsonb
) returns boolean language plpgsql security invoker set search_path = public as $$
begin
  if p_review is null or jsonb_typeof(p_review) <> 'object'
      or coalesce(p_review->>'state','') not in ('link_check','category_pending','verified')
      or (p_review->>'goodsKey') is distinct from p_goods_key
      or (p_review->>'partner') is distinct from p_partner
      or (p_review->>'group') is distinct from p_group
      or p_group not in ('wholesale1','retail1')
      or (p_review->>'mall') is distinct from
        (case p_group when 'wholesale1' then 'SMALL_00177' else 'SMALL_00019' end)
      or (p_review->>'state'='category_pending' and p_group <> 'wholesale1')
      or (p_review->>'state'='verified' and p_group <> 'retail1')
      or (p_review->>'state'='link_check') is distinct from (p_outcome='confirm_needed')
      or p_outcome not in ('sent','already_registered','confirm_needed') then
    return false;
  end if;
  perform 1 from public.shopling_market_pipeline_ledger
    where owner_id=p_owner and claim_run_id=p_run_id and goods_key=p_goods_key
      and product_group_key=p_group and ptn_goods_cd=p_partner and status='claimed'
      and (p_outcome <> 'sent' or (market_status='submit_armed' and submit_armed_at is not null))
      and registration_review is null for update;
  if not found then return false; end if;
  if not public.report_shopling_market_pipeline_task(p_run_id,p_goods_key,p_outcome,p_reason_code,p_message) then
    raise exception 'registration report conflict';
  end if;
  update public.shopling_market_pipeline_ledger set registration_review=p_review
    where owner_id=p_owner and goods_key=p_goods_key and claim_run_id=p_run_id and status=p_outcome;
  if not found then raise exception 'registration review conflict'; end if;
  return true;
end $$;

revoke all on function public.record_shopling_registration_review(uuid,text,text,text,text,text,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.record_shopling_registration_review(uuid,text,text,text,text,text,text,text,jsonb)
  to service_role;
