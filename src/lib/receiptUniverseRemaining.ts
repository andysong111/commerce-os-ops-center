import { acceptedCyclePrice, type CyclePriceAcceptance } from "./receiptSellerOffers.ts";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { StorefrontLink, StorefrontObservation } from "./receiptMarketObservation";
import { previewTargets } from "./receiptCorrectionPreview.ts";
import { correctionPolicyKey, policyMarketResult } from "./receiptCorrectionExecution.ts";
import { equalMotifPolicy } from "./receiptMotifPolicy.ts";
import { receiptMarketInUse } from "./receiptMarketUsage.ts";
import { manualHash } from "./receiptManualFlow.ts";
import type { RemainingKind, RemainingScope } from "./receiptUniverseRemainingFilters";
export { remainingFilters, type RemainingFilter, type RemainingScope } from "./receiptUniverseRemainingFilters.ts";

export type ReceiptHistory = {
  id?:string;
  input_snapshot: { rows: CorrectionRow[]; remainingReviewId?:string };
  result_snapshot: { index: number; outcomes: { id: string; result: string; target?: number|null; observed?: StorefrontObservation; marketChecked?:boolean; beforeWrites?:boolean; stages?:string[]; receipts?:{popup?:number; frame?:number; token?:string; rows:{id:string;outcome:string}[]}[] }[] };
  finished_at?: string | null;
  source_event_id?: string;
};

export function waitingReviewFromCycle(review: ReturnType<typeof remainingReview>, waiting: string[]) {
  const keys = new Set(waiting);
  return {...review, keys:review.keys.filter(key=>keys.has(key)), missing:review.missing.filter(key=>keys.has(key)),
    entries:review.entries.filter(entry=>keys.has(entry.r.link.key))};
}

export const remainingAuditId = (audit:string,range:RemainingScope) => manualHash(["remaining-account-review-v1",audit,range]);
export function remainingBatchId(reviewId:string, latestBatch:string|undefined, ready:CorrectionRow[]) {
  if (!latestBatch || !ready.length) return latestBatch || reviewId;
  return manualHash(["remaining-confirmed-batch-v1",reviewId,latestBatch,ready.map(correctionPolicyKey).sort()]);
}

export function remainingReview(waiting: string[], catalogKeys: string[], rows: CorrectionRow[],
  previous: ReceiptHistory[], original?: ReceiptHistory, range:RemainingScope="waiting", checkedAt="", observedTimes:ReadonlyMap<string,string>=new Map(), disposition?:{draft:string;month:string;scope:string;records:CyclePriceAcceptance[]}) {
  const firstGoods = new Set(original?.input_snapshot.rows.map(r => r.link.key));
  const all = [...catalogKeys, ...waiting];
  const keys = new Set(range==="cycle" ? all : range==="ledger" ? waiting : (original && waiting.length ? waiting : all).filter(k => !firstGoods.has(k)));
  const known = new Set<string>();
  const repeat = new Map<string,string>();
  const verified = new Map<string,{policy:string; observed:StorefrontObservation}>();
  const proofSources = new Map<string,string>();
  const touchedAfterAudit = new Set<string>();
  const identity = (l: StorefrontLink) => JSON.stringify([l.key,l.mall,l.account,l.code,l.id]);
  for (const job of previous) {
    // A row without an outcome can already have a live marketplace popup.
    const results = new Map(job.result_snapshot.outcomes.map(o=>[o.id,o]));
    for (const r of job.input_snapshot.rows) {
      const id = identity(r.link);
      const auditTime = Date.parse(observedTimes.get(r.link.id) || checkedAt);
      known.add(id);
      repeat.delete(id);
      verified.delete(id);
      proofSources.delete(id);
      const outcome = results.get(r.link.id);
      if (!job.finished_at || Date.parse(job.finished_at) >= auditTime) touchedAfterAudit.add(id);
      const observation = outcome?.observed;
      if (job.finished_at && job.result_snapshot.index === job.input_snapshot.rows.length &&
          outcome?.result === "반영 확인" && outcome.marketChecked && observation?.link &&
          outcome.target === r.target && Date.parse(observation.checkedAt) > auditTime &&
          Date.parse(observation.checkedAt) <= Date.parse(job.finished_at) && Date.parse(job.finished_at) <= Date.now()) {
        if (job.source_event_id) proofSources.set(id,job.source_event_id);
        verified.set(id,{policy:correctionPolicyKey(r),observed:observation});
      }
      const terminal = outcome && ((outcome.result==="반영 확인" && outcome.marketChecked) ||
        (outcome.result==="확인 필요" && outcome.beforeWrites && !outcome.receipts?.length) ||
        (outcome.result==="마켓 거절" && outcome.receipts?.some(receipt=>receipt.rows.some(o=>o.id===r.link.id && o.outcome==="failure"))));
      if (terminal && job.finished_at &&
          Date.parse(job.finished_at)<auditTime) repeat.set(id,correctionPolicyKey(r));
    }
  }
  const targetRows = rows.filter(r => keys.has(r.link.key)).map(r => {
    const proof = verified.get(identity(r.link));
    if (!proof || !receiptMarketInUse(r.link.mall) || r.parent === "제외" || r.options === "제외" ||
        r.price === "제외" || r.price === "현재가 유지" || !r.details.length || !r.target || !r.pack ||
        proof.policy !== correctionPolicyKey(r) || policyMarketResult(r,proof.observed) !== null ||
        !r.details.every(d => d.units === r.pack && d.cost > 0 &&
          d.offer === r.target! + (r.options === "해당 없음" ? 0 : d.targetSurcharge ?? NaN))) return r;
    touchedAfterAudit.delete(identity(r.link));
    return {...r, base:proof.observed.base!, onSale:true, parent:"일치", price:"일치",
      options:r.options === "해당 없음" ? "해당 없음" : "일치",
      details:r.details.map(d=>({...d,current:d.offer,available:equalMotifPolicy(r) && d.name!=="나뭇잎" ? d.available : true,
        surcharge:d.targetSurcharge ?? 0})), reason:"송신 후 실제 구매페이지에서 판매상태·구매가 대조 완료"} satisfies CorrectionRow;
  });
  const linked = new Set(targetRows.map(r => r.link.key));
  const eligible = new Set(previewTargets(targetRows).eligible.map(r => r.link.id));
  const classify = (r: CorrectionRow): RemainingKind => {
    if (!receiptMarketInUse(r.link.mall) || r.price === "제외" || r.parent === "제외" || (r.link.mall === "SMALL_00069" && r.link.account === "sns@276588")) return "제외";
    if (!equalMotifPolicy(r) && new Set(r.details.map(d=>d.barcode)).size !== r.details.length) return "옵션 연결 확인";
    if (!touchedAfterAudit.has(identity(r.link)) && r.price === "일치" && r.parent === "일치" && ["일치","해당 없음"].includes(r.options) &&
        r.target !== null && r.base === r.target && r.pack && r.details.length &&
        r.details.every(d => d.units === r.pack && d.offer !== null && d.current === d.offer)) return "반영 일치";
    if(disposition && !touchedAfterAudit.has(identity(r.link)) && disposition.records.some(a=>acceptedCyclePrice(a,r,disposition.draft,disposition.month,disposition.scope))) return "이번 차시 정상";
    if(r.sharedAccountPrice) return "정책 확인";
    if (eligible.has(r.link.id) && (!known.has(identity(r.link)) || repeat.get(identity(r.link)) === correctionPolicyKey(r)) &&
      r.options !== "확인 필요" &&
      r.pack && r.target && r.details.length && r.base !== null && r.onSale !== null &&
      r.details.every(d => d.cost > 0 && d.units === r.pack && d.offer !== null &&
        (r.options === "해당 없음" ? r.target === d.offer :
          d.targetSurcharge !== null && d.targetSurcharge >= 0 && r.target! + d.targetSurcharge === d.offer))) return "확정 변경";
    if (r.price !== "현재가 유지" && (r.target === null || !r.details.length)) return "정책 확인";
    return "판매처 확인";
  };
  return { keys: [...keys].sort(), missing: [...keys].filter(k => !linked.has(k)).sort(),
    siblingLinks: rows.filter(r => firstGoods.has(r.link.key) && !known.has(identity(r.link))).length,
    entries: targetRows.map(r => {
      const kind=classify(r);
      const proofSource=kind==="이번 차시 정상" && disposition ? "receipt-cycle-keep:"+disposition.draft+":"+disposition.month+":"+r.link.id :
        r.reason==="송신 후 실제 구매페이지에서 판매상태·구매가 대조 완료" ? proofSources.get(identity(r.link)) : r.sellerSource;
      return {r,kind,previous:known.has(identity(r.link)),proofSource};
    }) };
}
