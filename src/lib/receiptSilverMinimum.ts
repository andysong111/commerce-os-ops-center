import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { Outcome } from "./receiptCorrectionExecution";

export function isSilverMinimumReceipt(o: Outcome) {
  return o.id === "3346725" && o.key === "116552" && o.account === "everysale999" &&
    o.market === "도매꾹" && o.result === "마켓 거절" &&
    o.receipts.some((receipt, i) => o.stages[i] === "price" && receipt.rows.some(r =>
      r.id === o.id && r.outcome === "failure" && /최소판매금액.{0,12}5,?000원/.test(r.reason ?? "") &&
      /50개\s*[xX×]\s*80원/.test(r.reason ?? "")));
}
export function isSilverMinimumRow(row: CorrectionRow) {
  const l = row.link;
  return l.id === "3346725" && l.key === "116552" && l.mall === "SMALL_00069" &&
    l.account === "everysale999" && l.code === "47924506" && row.group === "도매3" &&
    row.options === "해당 없음" && row.target === 80 && row.pack === 1 && row.codes.length === 1 && row.codes[0] === "BCA4-1" &&
    row.details.length === 1 && row.details[0].barcode === "BCA4-1" && row.details[0].offer === 80 &&
    row.details[0].units === 1 && (row.details[0].cost ?? 0) > 0;
}
