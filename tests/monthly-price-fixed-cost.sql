begin;
do $$
declare r uuid; rule uuid; row1 public.commerce_monthly_price_items;
begin
  insert into public.commerce_monthly_price_runs(cycle_month,policy_version,source_hash,source_snapshot)
    values('2099-12','FIXTURE',repeat('b',64),'{}') returning id into r;
  insert into public.commerce_monthly_price_items(run_id,goods_key,candidate,state,plan)
    values(r,'fixture-1','{"options":[{"barcode":"BGG1-1"}]}','PREPARED','{"old":true}');
  update public.commerce_monthly_price_items set claim_token=gen_random_uuid(), claim_until=now()-interval '1 minute' where run_id=r and goods_key='fixture-1';
  perform public.set_bcode_fixed_selling_cost('BGG1-1','계란펀칭기',360,false,null);
  select revision into rule from public.commerce_bcode_fixed_selling_costs where barcode='BGG1-1' and unit_cost_krw=360;
  if rule is null then raise exception 'missing rule'; end if;
  select * into strict row1 from public.commerce_monthly_price_items where run_id=r and goods_key='fixture-1';
  if row1.claim_token is not null or row1.state<>'HELD' or row1.plan is not null or row1.fixed_price_codes<>array['BGG1-1'] then raise exception 'prepared price escaped'; end if;
  insert into public.commerce_monthly_price_items(run_id,goods_key,candidate) values
    (r,'fixture-2','{"options":[{"barcode":"BGG1-1"},{"barcode":"BBB2-1"}]}'),
    (r,'fixture-3','{"options":[{"barcode":"BBB2-1"}]}');
  if not exists(select 1 from public.commerce_monthly_price_items where run_id=r and goods_key='fixture-2' and fixed_price_codes=array['BGG1-1'] and state='HELD')
    or not exists(select 1 from public.commerce_monthly_price_items where run_id=r and goods_key='fixture-3' and state='QUEUED') then raise exception 'bad next cycle scope'; end if;
  begin
    perform public.set_bcode_fixed_selling_cost('BGG1-1','계란펀칭기',500,false,null); raise exception 'stale edit passed';
  exception when raise_exception then if sqlerrm<>'FIXED_COST_CHANGED' then raise; end if; end;
  begin
    perform public.set_bcode_fixed_selling_cost('BBB2-1','other',null,false,null); raise exception 'empty amount passed';
  exception when not_null_violation then null; end;
  perform public.set_bcode_fixed_selling_cost('BA1-1','short code',50,false,null);
  begin
    update public.commerce_monthly_price_items set state='QUEUED' where run_id=r and goods_key='fixture-1'; raise exception 'stale worker reopened fixed price';
  exception when check_violation then null; end;
  perform public.set_bcode_fixed_selling_cost('BBB2-1','other',400,false,null);
  perform public.set_bcode_fixed_selling_cost('BGG1-1','',null,true,rule);
  if not exists(select 1 from public.commerce_monthly_price_items where run_id=r and goods_key='fixture-1' and state='QUEUED' and plan is null)
    or not exists(select 1 from public.commerce_monthly_price_items where run_id=r and goods_key='fixture-2' and state='HELD' and fixed_price_codes=array['BBB2-1']) then raise exception 'release discarded sibling or reused stale plan'; end if;
  update public.commerce_monthly_price_items set claim_until=now()+interval '60 seconds' where run_id=r and goods_key='fixture-1';
  begin
    perform public.set_bcode_fixed_selling_cost('BGG1-1','egg',360,false,null); raise exception 'active run changed';
  exception when raise_exception then if sqlerrm<>'FIXED_COST_PRICE_JOB_ACTIVE' then raise; end if; end;
  if has_function_privilege('anon','public.set_bcode_fixed_selling_cost(text,text,integer,boolean,uuid)','EXECUTE') then raise exception 'untrusted write enabled'; end if;
end $$;
rollback;
