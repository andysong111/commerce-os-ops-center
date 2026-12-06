import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { StorefrontLink } from "./receiptMarketObservation";
import { previewTargets } from "./receiptCorrectionPreview.ts";
import { correctionPolicyKey } from "./receiptCorrectionExecution.ts";
import { equalMotifPolicy } from "./receiptMotifPolicy.ts";
import { receiptMarketInUse } from "./receiptMarketUsage.ts";
import type { RemainingFilter, RemainingScope } from "./receiptUniverseRemainingFilters";
export { remainingFilters, type RemainingFilter, type RemainingScope } from "./receiptUniverseRemainingFilters.ts";

export type ReceiptHistory = {
  input_snapshot: { rows: CorrectionRow[] };
  result_snapshot: { index: number; outcomes: { id: string; result: string; marketChecked?:boolean; beforeWrites?:boolean; receipts?:{rows:{id:string;outcome:string}[]}[] }[] };
  finished_at?: string | null;
};

export function remainingReview(waiting: string[], catalogKeys: string[], rows: CorrectionRow[],
  previous: ReceiptHistory[], original?: ReceiptHistory, range:RemainingScope="waiting", checkedAt="") {
  const firstGoods = new Set(original?.input_snapshot.rows.map(r => r.link.key));
  const all = [...catalogKeys, ...waiting];
  const keys = new Set(range==="cycle" ? all : (original && waiting.length ? waiting : all).filter(k => !firstGoods.has(k)));
  const known = new Set<string>();
  const repeat = new Map<string,string>();
  const identity = (l: StorefrontLink) => JSON.stringify([l.key,l.mall,l.account,l.code,l.id]);
  for (const job of previous) {
    // A row without an outcome can already have a live marketplace popup.
    const results = new Map(job.result_snapshot.outcomes.map(o=>[o.id,o]));
    for (const r of job.input_snapshot.rows) {
      const id = identity(r.link);
      known.add(id);
      repeat.delete(id);
      const outcome = results.get(r.link.id);
      const terminal = outcome && ((outcome.result==="반영 확인" && outcome.marketChecked) ||
        (outcome.result==="확인 필요" && outcome.beforeWrites && !outcome.receipts?.length) ||
        (outcome.result==="마켓 거절" && outcome.receipts?.some(receipt=>receipt.rows.some(o=>o.id===r.link.id && o.outcome==="failure"))));
      if (terminal && job.finished_at &&
          Date.parse(job.finished_at)<Date.parse(checkedAt)) repeat.set(id,correctionPolicyKey(r));
    }
  }
  const targetRows = rows.filter(r => keys.has(r.link.key));
  const linked = new Set(targetRows.map(r => r.link.key));
  const eligible = new Set(previewTargets(targetRows).eligible.map(r => r.link.id));
  const classify = (r: CorrectionRow): Exclude<RemainingFilter,"전체"|"연동 없음"> => {
    if (!receiptMarketInUse(r.link.mall) || r.price === "제외" || r.parent === "제외" || (r.link.mall === "SMALL_00069" && r.link.account === "sns@276588")) return "제외";
    if (!equalMotifPolicy(r) && new Set(r.details.map(d=>d.barcode)).size !== r.details.length) return "옵션 연결 확인";
    if (r.price === "일치" && r.parent === "일치" && ["일치","해당 없음"].includes(r.options) &&
        r.target !== null && r.base === r.target && r.pack && r.details.length &&
        r.details.every(d => d.units === r.pack && d.offer !== null && d.current === d.offer)) return "반영 일치";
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
    entries: targetRows.map(r => ({ r, kind: classify(r), previous: known.has(identity(r.link)) })) };
}
