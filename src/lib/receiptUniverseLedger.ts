import { manualHash } from "./receiptManualFlow.ts";
import { correctionPolicyKey } from "./receiptCorrectionExecution.ts";
import type { remainingReview } from "./receiptUniverseRemaining";

type Plan = ReturnType<typeof remainingReview>;

export function ledgerEvidence(draftId:string, month:string, scope:string, audit:string, checkedAt:string,
  waiting:string[], plan:Plan, active:boolean, unlinked:string[]) {
  const keySet = new Set(waiting);
  const ids = new Set<string>();
  if (keySet.size !== waiting.length || waiting.some(key=>!plan.keys.includes(key))) throw Error("대기 원장 상품 범위를 확인하세요.");
  const rows = plan.entries.map(({r,kind,proofSource})=>{
    if (ids.has(r.link.id)) throw Error("중복 마켓 연동 확인 필요");
    ids.add(r.link.id);
    return {key:r.link.key, id:r.link.id, mall:r.link.mall, account:r.link.account, code:r.link.code,
      kind, policy:correctionPolicyKey(r), source:proofSource || audit};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  const matched = rows.filter(row=>row.kind==="반영 일치" && keySet.has(row.key));
  const accepted = rows.filter(row=>row.kind==="이번 차시 정상" && keySet.has(row.key));
  const excluded = rows.filter(row=>row.kind==="제외" && keySet.has(row.key)).length;
  const ready = rows.filter(row=>row.kind==="확정 변경" && keySet.has(row.key)).length;
  const count = rows.filter(row=>keySet.has(row.key)).length;
  const missing = plan.missing.filter(key=>keySet.has(key)).length;
  const unresolved = rows.filter(r=>r.kind!=="반영 일치" && r.kind!=="이번 차시 정상" && r.kind!=="제외").length;
  const complete = !active && keySet.size>0 && rows.length>0 && !unresolved && !plan.missing.length && !unlinked.length;
  const fingerprint = manualHash(["receipt-ledger-v1",draftId,month,scope,audit,checkedAt,active,
    [...waiting].sort(),[...plan.keys].sort(),[...plan.missing].sort(),[...unlinked].sort(),
    rows.map(r=>[r.key,r.id,r.mall,r.account,r.code,r.kind,r.policy,r.source])]);
  return {fingerprint,scope,audit,checkedAt,goods:keySet.size,links:count,matched,accepted,excluded,ready,
    review:count-matched.length-accepted.length-excluded-ready,missing,cycleUnresolved:unresolved,
    cycleMissing:plan.missing.length,unlinkedCodes:unlinked.length,complete};
}
