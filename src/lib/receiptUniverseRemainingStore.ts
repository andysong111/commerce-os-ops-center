import { inSellerAuditWindow, sellerOfferChoice, sellerOfferSignature, sellerEvidenceSummary } from "./receiptSellerOffers";
import { saveSellerOffers, saveSellerReferences } from "./receiptSellerEvidenceStore";
import { readSellerOfferCsv, readSellerOptionReferences } from "./receiptSellerOfferCsv";
import { needsRemainingReview } from "./receiptUniverseRemainingFilters";
import { receiptHandoff, recoveredMarketProof, type RecoveredLink } from "./receiptRemainingDisposition";
import { readSeoIdPages } from "./seoStoragePages";
import { mobileWorkCenterConfig } from "./mobileWorkCenterAuth";
import { temporaryOpsIdentity } from "./opsLoginBypass";
import { enrolledReceiptBarcodeProofs } from "./receiptSeoCycle";
import { readReceiptRoundMembers } from "./receiptSeoEnrollment";
import { ledgerEvidence } from "./receiptUniverseLedger";
import { storeInventoryOperation } from "./inventoryStockControl";
import { monthlyDb } from "./monthlyPriceStore";
import { correctionBasis } from "./receiptCorrectionPreviewStore";
import { remainingReview, waitingReviewFromCycle, remainingBatchId, remainingAuditId, type ReceiptHistory, type RemainingFilter, type RemainingScope } from "./receiptUniverseRemaining";
export { remainingAuditId };

type Basis = Awaited<ReturnType<typeof correctionBasis>>;
export async function remainingPlan(draftId: string, month: string, basis: Basis, range:RemainingScope) {
  if (!basis.scope.allMarkets) throw Error("전체 쇼핑몰 코드를 포함하도록 실입고 전체 대조 테스트를 한 번 실행하세요.");
  const db = await monthlyDb();
  const jobs: (ReceiptHistory & {source_event_id:string})[] = [];
  const source = "receipt-correction:" + draftId + ":" + month;
  for (let offset = 0; ; offset += 25) {
    const result = await db.from("commerce_operation_runs").select("id,source_event_id,input_snapshot,result_snapshot,finished_at")
      .eq("operation_type","RECEIPT_POLICY_CORRECTION").eq("correlation_id",source)
      .order("created_at").order("id").range(offset,offset+24);
    if (result.error || !Array.isArray(result.data)) throw Error("이 차시의 송신 이력을 확인할 수 없습니다.");
    jobs.push(...result.data);
    if (result.data.length < 25) break;
  }
  const original = jobs.find(j => j.source_event_id === source);
  const review = remainingReview(basis.scope.waiting,basis.scope.auditedKeys,basis.scope.rows,jobs,original,
    range === "ledger" ? "cycle" : range,basis.scope.checkedAt,basis.scope.observedTimes,{draft:draftId,month,scope:basis.scope.receiptScope,records:basis.scope.acceptances});
  const byId=new Map(review.entries.map(e=>[e.r.link.id,e]));
  const unavailable=review.entries.filter(e=>needsRemainingReview(e.kind) && basis.scope.observations.get(e.r.link.id)?.notPurchasable);
  const recovered=await readSeoIdPages([...new Set(unavailable.map(e=>e.r.link.key))],keys=>db.from("seo_rotation_market_recoveries")
    .select("goods_key,old_link,new_link,market_key,market_login,market_product,profile,bcodes,receipt_hash")
    .eq("owner_id",mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId).in("goods_key",keys),"old_link");
  for(const raw of recovered){
    const h=raw as RecoveredLink, old=byId.get(h.old_link);
    if(!old || !needsRemainingReview(old.kind))continue;
    const proof=recoveredMarketProof(old,byId.get(h.new_link),h,basis.scope.observations.get(h.old_link));
    if(proof){old.kind="복구 연동 확인";old.proofSource=proof;}
  }
  const latestJob=new Map<string,ReceiptHistory>();
  for(const job of jobs)for(const row of job.input_snapshot.rows)latestJob.set(row.link.id,job);
  for(const e of review.entries){
    if(e.kind!=="판매처 확인")continue;
    const j=latestJob.get(e.r.link.id), submitted=j?.input_snapshot.rows.find(r=>r.link.id===e.r.link.id);
    const h=j && submitted && receiptHandoff(j,submitted,e.r,basis.scope.observations.get(e.r.link.id));
    if(h){e.kind="조회 불가 인계";e.proofSource=[h.source,h.reason,h.owner,h.method,h.deadline].join(" · ");}
  }
  const plan = range === "ledger" ? waitingReviewFromCycle(review,basis.scope.waiting) : review;
  const unfinished = jobs.filter(j => j.result_snapshot.index < j.input_snapshot.rows.length);
  const active = unfinished.length>0;
  const activeAudit = unfinished.map(j=>j.source_event_id).find(s=>s.startsWith(source+":remaining:"))?.split(":").at(-1);
  const ready = plan.entries.filter(e => e.kind === "확정 변경").map(e => e.r);
  const ids = ready.map(r => r.link.id).sort();
  const reviewId = remainingAuditId(basis.scope.auditId,range);
  const prefix = source+":remaining:";
  const latest = jobs.filter(j => j.source_event_id === prefix+reviewId ||
    (j.source_event_id.startsWith(prefix) && j.input_snapshot.remainingReviewId === reviewId)).at(-1);
  const ledger = range === "ledger" ? ledgerEvidence(draftId,month,basis.scope.receiptScope,basis.scope.auditId,basis.checkedAt,
    basis.scope.waiting,review,
    active,basis.scope.unlinkedCodes, basis.scope.unlinkedCodes.length ? enrolledReceiptBarcodeProofs(
      await readReceiptRoundMembers(db, mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId, draftId)) : undefined) : undefined;
  return { plan, ledger, active, activeAudit, ids, reviewId, auditId:remainingBatchId(reviewId,latest?.source_event_id.slice(prefix.length),ready) };
}

export async function remainingReport(draftId:string, month:string, filter:RemainingFilter, page:number, range:RemainingScope) {
  const b = await correctionBasis(draftId, month);
  const assessment = await remainingPlan(draftId,month,b,range);
  const recorded = assessment.ledger ? await hasLedgerReceipt(draftId,month,assessment.ledger.fingerprint) : false;
  return renderRemainingReport(draftId,month,filter,page,range,b,assessment,recorded);
}
function renderRemainingReport(draftId:string, month:string, filter:RemainingFilter, page:number, range:RemainingScope,
  b:Basis, {plan,ledger,active,activeAudit,ids,auditId}:Awaited<ReturnType<typeof remainingPlan>>, recorded:boolean) {
  const totals: Record<string,number> = { "연동 없음": plan.missing.length };
  for (const e of plan.entries) totals[e.kind] = (totals[e.kind] || 0) + 1;
  const accounts = new Map<string,{market:string;account:string;links:number;ready:number;matched:number}>();
  for (const {r,kind} of plan.entries) {
    const k = JSON.stringify([r.link.mall,r.link.account]);
    const a = accounts.get(k) ?? {market:r.market,account:r.link.account,links:0,ready:0,matched:0};
    a.links++; if (kind==="확정 변경") a.ready++; if (kind==="반영 일치") a.matched++;
    accounts.set(k,a);
  }
  const pending = plan.entries.filter(e=>needsRemainingReview(e.kind));
  totals["남은 항목"] = pending.length;
  const details = filter==="남은 항목" ? pending : plan.entries.filter(e=>filter==="전체" || filter===e.kind);
  return { draftId,month,range,auditId,activeAudit,sellerSummary:sellerEvidenceSummary(plan.entries),ledger:ledger && {accepted:ledger.accepted.length,matched:ledger.matched.length,recorded,complete:ledger.complete},revision:b.revision,ids,active, totals, checkedAt:b.checkedAt,
    goods:plan.keys.length, links:plan.entries.length, missing:plan.missing, siblingLinks:plan.siblingLinks,
    unlinkedBarcodes:range === "cycle" ? b.scope.unlinkedCodes : [],
    accounts:[...accounts.values()].sort((a,b)=>a.market.localeCompare(b.market)||a.account.localeCompare(b.account)),
    total:details.length, rows:details.slice(page*35,(page+1)*35).map(({r,kind,previous,proofSource})=>({
      key:r.link.key,id:r.link.id,code:r.link.code,market:r.market,account:r.link.account,name:r.name,
      kind,sellerHistory:r.sellerHistory?.map(h=>({...h,policy:r.details.find(d=>d.optionId===h.optionId && d.barcode===h.barcode)?.offer??null})),price:r.price,parent:r.parent,options:r.options,base:r.base,target:r.target,
      reason:kind==="복구 연동 확인" || kind==="조회 불가 인계" ? proofSource : kind==="이번 차시 정상" ? "사용자 확인 · 이번 차시 현재가 유지" : kind==="옵션 연결 확인" ? "같은 입고 B코드가 여러 옵션에 연결돼 적용 범위 확인 필요" : previous ? "기존 송신 이력 대조 · "+r.reason : r.reason,
    })) };
}

const ledgerOperation = "RECEIPT_LEDGER_RECONCILIATION";
const ledgerCorrelation = (id:string,month:string) => "receipt-ledger:"+id+":"+month;
async function hasLedgerReceipt(id:string,month:string,fingerprint:string) {
  const db = await monthlyDb();
  const result = await db.from("commerce_operation_runs").select("source_event_id,fingerprint:input_snapshot->>fingerprint")
    .eq("operation_type",ledgerOperation).eq("correlation_id",ledgerCorrelation(id,month))
    .eq("status","SUCCEEDED").eq("source_event_id","receipt-ledger:"+fingerprint).maybeSingle();
  if(result.error) throw Error("차시 대조 완료 기록 조회 실패");
  const receipt=result.data as {fingerprint?:unknown;source_event_id?:unknown}|null;
  return receipt?.fingerprint===fingerprint && receipt.source_event_id==="receipt-ledger:"+fingerprint;
}
export async function reconcileSellerEvidence(id:string,month:string,csv?:string) {
  const b=await correctionBasis(id,month);
  const a=await remainingPlan(id,month,b,"ledger");
  if(a.active) throw Error("실행 중인 송신의 결과를 받은 뒤 다시 대조하세요.");
  const pending=new Map(a.plan.entries.filter(e=>needsRemainingReview(e.kind)).map(e=>[e.r.link.id,e.r]));
  const choices=new Map<string,NonNullable<ReturnType<typeof b.scope.observations.get>>>();
  for(const key of pending.keys()) {
    const o=b.scope.observations.get(key);
    if(o?.state==="observed") choices.set(key,o);
  }
  const historyFile=csv?.split(/\r?\n/,1)[0]?.includes("점검 당시 마켓 옵션포함 가격");
  const refs=historyFile ? readSellerOptionReferences(csv!,pending).filter(ref=>
    !pending.get(ref.link.id)?.sellerHistory?.some(r=>r.optionId===ref.optionId && r.barcode===ref.barcode && r.observedAt>=ref.observedAt)) : [];
  for(const o of csv && !historyFile ? readSellerOfferCsv(csv,pending) : []) {
    if(!inSellerAuditWindow(o,b.scope.observations.get(o.link.id)?.checkedAt ?? b.scope.checkedAt)) continue;
    choices.set(o.link.id,sellerOfferChoice(choices.get(o.link.id),o));
  }
  const changed=[...choices.values()].filter(o=>{
    const prior=b.scope.sellerOffers.get(o.link.id);
    if(!prior) return true;
    const latest=sellerOfferChoice(prior,o);
    return latest.checkedAt!==prior.checkedAt || sellerOfferSignature(latest)!==sellerOfferSignature(prior);
  });
  if(changed.length || refs.length) {
    await saveSellerReferences(id,month,b.scope.receiptScope,b.scope.auditId,refs);
    await saveSellerOffers(id,month,b.scope.receiptScope,b.scope.auditId,changed);
    return recordLedgerReconciliation(id,month);
  }
  return persistLedger(id,month,b,a);
}
export async function recordLedgerReconciliation(id:string,month:string) {
  const basis=await correctionBasis(id,month);
  return persistLedger(id,month,basis,await remainingPlan(id,month,basis,"ledger"));
}
async function persistLedger(id:string,month:string,basis:Basis,assessment:Awaited<ReturnType<typeof remainingPlan>>) {
  const {ledger}=assessment;
  if(!ledger || !ledger.goods) throw Error("이 차시의 가격 대기 상품을 확인하세요.");
  if(!await hasLedgerReceipt(id,month,ledger.fingerprint)) {
    await storeInventoryOperation({operationType:ledgerOperation,sourceEventId:"receipt-ledger:"+ledger.fingerprint,
      correlationId:ledgerCorrelation(id,month),snapshot:{draftId:id,month,...ledger}});
    if(!await hasLedgerReceipt(id,month,ledger.fingerprint)) throw Error("6단계 대조 결과 저장 확인 필요");
  }
  return {goods:ledger.goods,links:ledger.links,matched:ledger.matched.length,ready:ledger.ready,review:ledger.review,
    excluded:ledger.excluded,missing:ledger.missing,complete:ledger.complete,
    report:renderRemainingReport(id,month,"남은 항목",0,"ledger",basis,assessment,true)};
}
// Only fully reconciled receipts need an expensive live revalidation when opening step 7.
export async function ledgerCloseConfirmed(id:string,month:string,scope:string) {
  const db=await monthlyDb();
  const candidates=await db.from("commerce_operation_runs").select("source_event_id")
    .eq("operation_type",ledgerOperation).eq("correlation_id",ledgerCorrelation(id,month))
    .eq("input_snapshot->>scope",scope).eq("input_snapshot->>complete","true").eq("status","SUCCEEDED").limit(1);
  if(candidates.error) throw Error("6단계 마감 기록 조회 실패");
  if(!Array.isArray(candidates.data)) throw Error("6단계 마감 기록 응답 확인 필요");
  if(!candidates.data.length) return false;
  const {ledger}=await remainingPlan(id,month,await correctionBasis(id,month),"ledger");
  return !!ledger?.complete && ledger.scope===scope && hasLedgerReceipt(id,month,ledger.fingerprint);
}
