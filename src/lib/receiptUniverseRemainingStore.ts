import { monthlyDb } from "./monthlyPriceStore";
import { correctionBasis } from "./receiptCorrectionPreviewStore";
import { remainingReview, remainingBatchId, remainingAuditId, type ReceiptHistory, type RemainingFilter, type RemainingScope } from "./receiptUniverseRemaining";
export { remainingAuditId };

type Basis = Awaited<ReturnType<typeof correctionBasis>>;
export async function remainingPlan(draftId: string, month: string, basis: Basis, range:RemainingScope) {
  if (!basis.scope.allMarkets) throw Error("전체 쇼핑몰 코드를 포함하도록 실입고 전체 대조 테스트를 한 번 실행하세요.");
  const db = await monthlyDb();
  const jobs: (ReceiptHistory & {source_event_id:string})[] = [];
  const source = "receipt-correction:" + draftId + ":" + month;
  for (let offset = 0; ; offset += 25) {
    const result = await db.from("commerce_operation_runs").select("source_event_id,input_snapshot,result_snapshot,finished_at")
      .eq("operation_type","RECEIPT_POLICY_CORRECTION").eq("correlation_id",source)
      .order("created_at").order("id").range(offset,offset+24);
    if (result.error || !Array.isArray(result.data)) throw Error("이 차시의 송신 이력을 확인할 수 없습니다.");
    jobs.push(...result.data);
    if (result.data.length < 25) break;
  }
  const original = jobs.find(j => j.source_event_id === source);
  const plan = remainingReview(basis.scope.waiting,basis.scope.auditedKeys,basis.scope.rows,jobs,original,range,basis.scope.checkedAt);
  const unfinished = jobs.filter(j => j.result_snapshot.index < j.input_snapshot.rows.length);
  const active = unfinished.length>0;
  const activeAudit = unfinished.map(j=>j.source_event_id).find(s=>s.startsWith(source+":remaining:"))?.split(":").at(-1);
  const ready = plan.entries.filter(e => e.kind === "확정 변경").map(e => e.r);
  const ids = ready.map(r => r.link.id).sort();
  const reviewId = remainingAuditId(basis.scope.auditId,range);
  const prefix = source+":remaining:";
  const latest = jobs.filter(j => j.source_event_id === prefix+reviewId ||
    (j.source_event_id.startsWith(prefix) && j.input_snapshot.remainingReviewId === reviewId)).at(-1);
  return { plan, active, activeAudit, ids, reviewId, auditId:remainingBatchId(reviewId,latest?.source_event_id.slice(prefix.length),ready) };
}

export async function remainingReport(draftId:string, month:string, filter:RemainingFilter, page:number, range:RemainingScope) {
  const b = await correctionBasis(draftId, month);
  const {plan, active, activeAudit, ids, auditId} = await remainingPlan(draftId,month,b,range);
  const totals: Record<string,number> = { "연동 없음": plan.missing.length };
  for (const e of plan.entries) totals[e.kind] = (totals[e.kind] || 0) + 1;
  const accounts = new Map<string,{market:string;account:string;links:number;ready:number;matched:number}>();
  for (const {r,kind} of plan.entries) {
    const k = JSON.stringify([r.link.mall,r.link.account]);
    const a = accounts.get(k) ?? {market:r.market,account:r.link.account,links:0,ready:0,matched:0};
    a.links++; if (kind==="확정 변경") a.ready++; if (kind==="반영 일치") a.matched++;
    accounts.set(k,a);
  }
  const details = plan.entries.filter(e => filter==="전체" || filter===e.kind);
  return { draftId,month,range,auditId,activeAudit,revision:b.revision,ids,active, totals, checkedAt:b.checkedAt,
    goods:plan.keys.length, links:plan.entries.length, missing:plan.missing, siblingLinks:plan.siblingLinks,
    unlinkedBarcodes:range === "cycle" ? b.scope.unlinkedCodes : [],
    accounts:[...accounts.values()].sort((a,b)=>a.market.localeCompare(b.market)||a.account.localeCompare(b.account)),
    total:details.length, rows:details.slice(page*35,(page+1)*35).map(({r,kind,previous})=>({
      key:r.link.key,id:r.link.id,code:r.link.code,market:r.market,account:r.link.account,name:r.name,
      kind,price:r.price,parent:r.parent,options:r.options,base:r.base,target:r.target,
      reason:kind==="옵션 연결 확인" ? "같은 입고 B코드가 여러 옵션에 연결돼 적용 범위 확인 필요" : previous ? "기존 송신 이력 대조 · "+r.reason : r.reason,
    })) };
}
