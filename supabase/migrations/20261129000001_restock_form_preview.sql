-- Explicit form previews use a frozen body and never participate in receipt activation.
alter table public.receipt_restock_alerts drop constraint restock_operator_test_shape;
alter table public.receipt_restock_alerts add constraint restock_operator_test_shape check (
  (barcode is not null and not (details ?| array['operatorTest','previewTest'])) or
  (barcode is null and sender is not null and sender ~ '^010[0-9]{8}$' and job_id is null and draft_id is null
    and status <> 'WAITING' and (details='{"operatorTest":true}'::jsonb or (
      details @> '{"previewTest":true}'::jsonb and details ? 'mode' and details->>'mode' in ('pilot','live')
      and not (details ? 'operatorTest') and (status in ('SENT','CANCELED') or sent_body is not null)
    )))
);
create function public.request_restock_preview(p_owner uuid,p_id uuid,p_sender text,p_phone text,
  p_mode text,p_body text,p_barcode text,p_hash text) returns boolean language plpgsql set search_path='' as $$
begin
  perform 1 from public.receipt_restock_settings where owner_id=p_owner and sender=p_sender
    and mode=p_mode and mode in ('pilot','live') for share;
  if not found or coalesce(length(p_body),0) not between 1 and 2000 or
    (p_barcode is not null and p_barcode !~ '^B[A-Z]{1,2}[0-9]+-[0-9]+$') then return false; end if;
  insert into public.receipt_restock_alerts(id,owner_id,phone,last_four,sender,sent_body,details,registration_hash,status,note)
    values(p_id,p_owner,p_phone,right(p_phone,4),p_sender,p_body,
      jsonb_build_object('previewTest',true,'mode',p_mode,'testBarcode',p_barcode),p_hash,'READY','WAIT')
    on conflict do nothing;
  return exists(select 1 from public.receipt_restock_alerts where id=p_id and owner_id=p_owner
    and details @> '{"previewTest":true}' and registration_hash=p_hash);
end;
$$;
revoke all on function public.request_restock_preview(uuid,uuid,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.request_restock_preview(uuid,uuid,text,text,text,text,text,text) to service_role;

drop trigger cancel_pending_operator_tests on public.receipt_restock_settings;
create or replace function public.cancel_pending_receipt_restock_tests() returns trigger language plpgsql set search_path='' as $$
begin
  update public.receipt_restock_alerts set status='CANCELED',sent_body=null,phone=null,note=null,finished_at=now()
  where owner_id=old.owner_id and barcode is null and status='READY';
  return new;
end;
$$;
revoke all on function public.cancel_pending_receipt_restock_tests() from public,anon,authenticated;
create trigger cancel_pending_operator_tests after update of mode,sender on public.receipt_restock_settings
for each row when (new.mode<>old.mode or new.sender<>old.sender)
execute function public.cancel_pending_receipt_restock_tests();

create or replace function public.next_receipt_restock_alert(p_owner uuid,p_pilot_phone text)
returns setof public.receipt_restock_alerts language sql set search_path='' as $$
  with candidate as (
    select id from public.receipt_restock_alerts
    where owner_id=p_owner and status in ('READY','SENDING','REVIEW') and next_check_at<=now()
      and (status in ('REVIEW','SENDING') or
        (barcode is not null and (p_pilot_phone is null or phone=p_pilot_phone)) or
        (barcode is null and ((details='{"operatorTest":true}' and sender=p_pilot_phone) or
          (details @> '{"previewTest":true}' and ((p_pilot_phone is null and details->>'mode'='live') or
           (sender=p_pilot_phone and details->>'mode'='pilot'))))))
    order by case when status='SENDING' then 0 when barcode is null then 1 else 2 end,next_check_at,created_at,id
    limit 1 for update skip locked
  )
  update public.receipt_restock_alerts a set next_check_at=now()+interval '2 minutes'
  from candidate c where a.id=c.id returning a.*;
$$;

create or replace function public.claim_receipt_restock_alert(p_owner uuid,p_id uuid,p_attempt uuid,p_sender text,
  p_mode text,p_body text,p_details jsonb,p_evidence jsonb)
returns boolean language plpgsql set search_path='' as $$
begin
  perform 1 from public.receipt_restock_settings where owner_id=p_owner and sender=p_sender
    and mode=p_mode and mode in ('pilot','live') for share;
  if not found then return false; end if;
  update public.receipt_restock_alerts set status='SENDING',sender=p_sender,attempt_id=p_attempt,
    attempted_at=now(),sent_body=p_body,evidence=p_evidence,next_check_at=now()+interval '2 minutes',note='HISTORY'
    where owner_id=p_owner and id=p_id and status='READY' and details=p_details and
    ((barcode is not null and (p_mode='live' or phone=p_sender)) or
     (barcode is null and details @> '{"previewTest":true}' and details->>'mode'=p_mode and sender=p_sender and sent_body=p_body
      and p_evidence @> '{"previewTest":true,"operatorTest":false,"pilot":false}') or
     (barcode is null and details='{"operatorTest":true}' and p_mode='pilot' and sender=p_sender and p_evidence->'operatorTest'='true'::jsonb));
  return found;
exception when unique_violation then return false;
end;
$$;

create or replace function public.schedule_restock_activation(p_owner uuid,p_test uuid) returns boolean
language plpgsql set search_path='' as $$
declare r public.receipt_restock_alerts;
begin
  select * into r from public.receipt_restock_alerts
    where id=p_test and owner_id=p_owner and barcode is null and details='{"operatorTest":true}' for update;
  if not found or r.status not in ('READY','SENDING','REVIEW','SENT') then return false;end if;
  if r.status='SENT' then
    if r.evidence->>'operatorTest' is distinct from 'true'
      or r.evidence->>'pilot' is distinct from 'true'
      or coalesce(r.evidence->>'shoplingHistoryNo','') !~ '^[0-9]+$' then return false;end if;
    update public.receipt_restock_settings set mode='live',activate_after_test=null
      where owner_id=p_owner and mode='pilot' and sender=r.sender;
  else
    update public.receipt_restock_settings set activate_after_test=p_test
      where owner_id=p_owner and mode='pilot' and sender=r.sender;
  end if;
  return found;
end;
$$;

-- Discover option codes, then resolve every candidate against the current Product Master.
create function public.restock_option_barcodes(p_account text, p_base text)
returns table(barcode text) language sql stable set search_path='' as $$
  select distinct i.barcode from public.shopling_bcode_option_index i
  where i.account_fingerprint=p_account and p_base ~ '^B[A-Z]{1,2}[0-9]+$'
    and i.barcode like p_base || '-%'
  order by i.barcode limit 100;
$$;
revoke all on function public.restock_option_barcodes(text,text) from public,anon,authenticated;
grant execute on function public.restock_option_barcodes(text,text) to service_role;
