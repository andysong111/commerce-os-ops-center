begin;
do $$
declare
  owner uuid:=gen_random_uuid(); a uuid:=gen_random_uuid(); other uuid:=gen_random_uuid();
  receipt uuid:=gen_random_uuid(); draft text:='fast-purchase-draft:12345678901234567890';
  correlation text:='receipt-onsale:'||draft; code text:='BCE6-1'; job text:='receipt-onsale:'||receipt||':'||code;
  snapshot jsonb; attempt uuid:=gen_random_uuid(); found_id uuid;
begin
  if has_table_privilege('anon','receipt_restock_alerts','SELECT') or has_table_privilege('authenticated','receipt_restock_alerts','SELECT') or
    has_function_privilege('authenticated','public.next_receipt_restock_alert(uuid,text)','execute') then raise exception 'customer data exposed'; end if;
  insert into receipt_restock_alerts(id,owner_id,barcode,phone,last_four,registration_hash,details,created_at) values
    (a,owner,code,'01000001111','1111',repeat('a',64),'{}', now()-interval '2 days'),
    (other,owner,code,'01000002222','2222',repeat('b',64),'{}',now()+interval '1 minute');
  begin
    insert into receipt_restock_alerts(id,owner_id,barcode,phone,last_four,registration_hash,details) values(gen_random_uuid(),owner,code,'01000001111','1111',repeat('c',64),'{}');
    raise exception 'duplicate accepted';
  exception when unique_violation then null; end;
  insert into commerce_operation_runs(operation_type,status,source,source_event_id,correlation_id,input_snapshot,result_snapshot)
  values('CHINA_ORDER_COMMITMENT_EVENT','SUCCEEDED','ops-center-internal-china-receipt','restock-test:receipt',draft,
    jsonb_build_object('barcode',code,'sourceRunId',draft,'status','PARTIALLY_RECEIVED','payload',jsonb_build_object('receiptId',receipt,'draftId',draft)),
    jsonb_build_object('barcode',code,'receivedNow',2,'accepted',true,'receiptId',receipt,'draftId',draft));
  perform refresh_receipt_restock_alerts(owner);
  if (select status from receipt_restock_alerts where id=a)<>'WAITING' then raise exception 'receipt alone unlocked'; end if;
  insert into commerce_operation_runs(operation_type,status,source,source_event_id,correlation_id,input_snapshot)
  values('SHOPLING_STOCK_STATUS_SYNC_EVENT','SUCCEEDED','COMMERCE_OS_INVENTORY_STOCK_CONTROL',correlation||':dispatch:0',correlation,
    jsonb_build_object('jobId',job,'barcode',code,'outcome','STARTED','evidence',jsonb_build_object('receiptId',receipt,'draftId',draft)));
  snapshot:=jsonb_build_object('jobId',job,'barcode',code,'desiredStatus','ON_SALE','outcome','SUCCEEDED','evidence',jsonb_build_object('stockPlanComplete',true,'marketFailureCount',1));
  insert into commerce_operation_runs(operation_type,status,source,source_event_id,correlation_id,input_snapshot)
  values('SHOPLING_STOCK_STATUS_SYNC_EVENT','SUCCEEDED','COMMERCE_OS_INVENTORY_STOCK_CONTROL',job||':SUCCEEDED',correlation,snapshot);
  perform refresh_receipt_restock_alerts(owner);
  if (select status from receipt_restock_alerts where id=a)<>'WAITING' then raise exception 'market failure unlocked'; end if;
  update commerce_operation_runs set input_snapshot=jsonb_set(snapshot,'{evidence,marketFailureCount}','0') where source_event_id=job||':SUCCEEDED';
  perform refresh_receipt_restock_alerts(owner); perform refresh_receipt_restock_alerts(owner);
  if (select status from receipt_restock_alerts where id=a)<>'READY' or (select status from receipt_restock_alerts where id=other)<>'WAITING'
    or (select total from receipt_restock_draft_counts(owner,draft) where state='READY')<>1 then raise exception 'wrong order scope'; end if;
  if exists(select * from next_receipt_restock_alert(owner,'01000002222')) then raise exception 'wrong pilot recipient'; end if;
  select id into found_id from next_receipt_restock_alert(owner,'01000001111');
  if found_id is distinct from a or exists(select * from next_receipt_restock_alert(owner,null)) then raise exception 'lease not exclusive';end if;
  insert into receipt_restock_settings(owner_id,sender,mode) values(owner,'01000001111','pilot');
  if claim_receipt_restock_alert(owner,a,attempt,'01000001111','live','test','{}','{}') or
     claim_receipt_restock_alert(owner,a,attempt,'01000001111','pilot','test','{"old":true}','{}') then raise exception 'mode or edit race'; end if;
  if not claim_receipt_restock_alert(owner,a,attempt,'01000001111','pilot','test','{}','{}') or
     claim_receipt_restock_alert(owner,a,gen_random_uuid(),'01000001111','pilot','test','{}','{}') then raise exception 'repeat claim'; end if;
  update receipt_restock_alerts set status='REVIEW',next_check_at=now() where id=a;
  if (select status from next_receipt_restock_alert(owner,'')) is distinct from 'REVIEW' or
     claim_receipt_restock_alert(owner,a,attempt,'01000001111','pilot','test','{}','{}') then raise exception 'ambiguous submission rearmed'; end if;
  update receipt_restock_alerts set status='SENT',phone=null,sent_body=null,delivery_key='confirmed-test' where id=a;
  perform refresh_receipt_restock_alerts(owner);
  if exists(select * from next_receipt_restock_alert(owner,null)) then raise exception 'future or completed request dispatched';end if;
  if not (receipt_restock_draft_page(owner,draft,0)->'items' @> jsonb_build_array(jsonb_build_object('id',a,'status','SENT')))
    then raise exception 'completed reservation lost from purchase-run history'; end if;
end $$;
do $$
declare
  owner uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); req2 uuid:=gen_random_uuid();
  sender text:='01000001111'; phone text:='01000002222'; sig text:=repeat('a',64);
  details jsonb:='{"operatorTest":true}'; attempt uuid:=gen_random_uuid();
begin
  if has_function_privilege('authenticated','public.request_receipt_restock_test(uuid,uuid,text,text,text)','execute')
     or has_function_privilege('anon','public.request_receipt_restock_test(uuid,uuid,text,text,text)','execute')
     then raise exception 'test registration is public'; end if;
  insert into receipt_restock_settings(owner_id,sender,mode) values(owner,sender,'off');
  if request_receipt_restock_test(owner,req,sender,phone,sig) then raise exception 'off dispatched';end if;
  update receipt_restock_settings set mode='pilot' where owner_id=owner;
  if request_receipt_restock_test(owner,req,phone,phone,sig) or
     not request_receipt_restock_test(owner,req,sender,phone,sig) or not request_receipt_restock_test(owner,req,sender,phone,sig)
     or request_receipt_restock_test(owner,req2,sender,phone,sig) or request_receipt_restock_test(owner,req,sender,phone,repeat('b',64))
     then raise exception 'test registration not unique or not idempotent';end if;
  if exists(select 1 from next_receipt_restock_alert(owner,null)) or exists(select 1 from next_receipt_restock_alert(owner,phone))
    or (select id from next_receipt_restock_alert(owner,sender)) is distinct from req then raise exception 'wrong pilot recipient selection';end if;
  if has_function_privilege('authenticated','public.schedule_restock_activation(uuid,uuid)','execute') or
     schedule_restock_activation(gen_random_uuid(),req) or not schedule_restock_activation(owner,req)
     then raise exception 'owner activation boundary';end if;
  update receipt_restock_settings set mode='off' where owner_id=owner;
  if (select activate_after_test from receipt_restock_settings where owner_id=owner) is not null
    then raise exception 'disabled test left activation armed';end if;
  if (select r.status='CANCELED' and r.phone is null from receipt_restock_alerts r where r.id=req) is not true then raise exception 'stale test retained';end if;
  update receipt_restock_settings set mode='pilot' where owner_id=owner;
  if not request_receipt_restock_test(owner,req2,sender,phone,sig) or
    claim_receipt_restock_alert(owner,req2,attempt,sender,'pilot','test',details,'{}') or
    claim_receipt_restock_alert(owner,req2,attempt,sender,'live','test',details,details) or
    not claim_receipt_restock_alert(owner,req2,attempt,sender,'pilot','test',details,details) or
    claim_receipt_restock_alert(owner,req2,attempt,sender,'pilot','test',details,details) then raise exception 'operator claim failed isolation';end if;
  if exists(select 1 from receipt_restock_draft_members(owner,'any-draft')) then raise exception 'test leaked into purchase batch';end if;
  if not schedule_restock_activation(owner,req2) then raise exception 'active test could not be selected';end if;
  update receipt_restock_alerts set status='REVIEW' where id=req2;
  if (select mode from receipt_restock_settings where owner_id=owner)<>'pilot' then raise exception 'ambiguous result enabled customers';end if;
  update receipt_restock_alerts set status='SENT',phone=null,sent_body=null,
    evidence='{"operatorTest":true,"pilot":true,"shoplingHistoryNo":"1"}' where id=req2;
  if (select mode='live' and activate_after_test is null from receipt_restock_settings where owner_id=owner) is not true
    then raise exception 'confirmed selected receipt did not activate';end if;
  update receipt_restock_settings set mode='pilot' where owner_id=owner;
  if not schedule_restock_activation(owner,req2) then raise exception 'completed receipt rejected';end if;
  if (select mode from receipt_restock_settings where owner_id=owner)<>'live' then raise exception 'lost race with a completed receipt';end if;
end $$;
do $$
declare
  own uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); attempt uuid:=gen_random_uuid();
  sender text:='01000001111'; phone text:='01000002222'; sig text:=repeat('c',64);
  body text:='model preview'; d jsonb; ev jsonb:='{"previewTest":true,"operatorTest":false,"pilot":false}';
begin
  insert into shopling_bcode_option_index(account_fingerprint,barcode,goods_key,source,refresh_id,last_seen_at)
    values ('fixture-a','BCE6-1','1','test',req,now()),('fixture-a','BCE6-1','2','test',req,now()),
           ('fixture-a','BCE6-2','3','test',req,now()),('fixture-b','BCE6-3','4','test',req,now()),
           ('fixture-a','BCE60-1','5','test',req,now());
  if (select array_agg(barcode order by barcode) from restock_option_barcodes('fixture-a','BCE6'))
    is distinct from array['BCE6-1','BCE6-2'] or has_function_privilege('anon','public.restock_option_barcodes(text,text)','execute')
    then raise exception 'option search account, prefix or duplicate'; end if;
  if has_function_privilege('authenticated','public.request_restock_preview(uuid,uuid,text,text,text,text,text,text)','execute')
     then raise exception 'public preview'; end if;
  insert into receipt_restock_settings(owner_id,sender,mode) values(own,sender,'live');
  if request_restock_preview(own,req,sender,phone,'pilot',body,'BCE6-1',sig)
    or not request_restock_preview(own,req,sender,phone,'live',body,'BCE6-1',sig)
    or not request_restock_preview(own,req,sender,phone,'live',body,'BCE6-1',sig)
    or request_restock_preview(own,gen_random_uuid(),sender,phone,'live',body,'BCE6-1',sig)
    then raise exception 'form preview mode / idempotency'; end if;
  if schedule_restock_activation(own,req) or exists(select 1 from next_receipt_restock_alert(own,sender))
    or (select id from next_receipt_restock_alert(own,null)) is distinct from req
    then raise exception 'form preview routing'; end if;
  select details into d from receipt_restock_alerts where id=req;
  if claim_receipt_restock_alert(own,req,attempt,sender,'live','wrong',d,ev)
    or claim_receipt_restock_alert(own,req,attempt,sender,'live',body,d,'{"operatorTest":true}')
    or not claim_receipt_restock_alert(own,req,attempt,sender,'live',body,d,ev)
    or claim_receipt_restock_alert(own,req,gen_random_uuid(),sender,'live',body,d,ev)
    then raise exception 'form preview claim mismatch'; end if;
  update receipt_restock_alerts set status='SENT',phone=null,sent_body=null where id=req;
  req:=gen_random_uuid();
  perform request_restock_preview(own,req,sender,phone,'live',body,null,sig);
  update receipt_restock_settings set mode='off' where owner_id=own;
  if (select status from receipt_restock_alerts where id=req) is distinct from 'CANCELED'
    then raise exception 'form preview not canceled on off'; end if;
end $$;
rollback;
