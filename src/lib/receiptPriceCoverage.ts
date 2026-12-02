import type { ReceiptOnSaleRow } from "./receiptOnSaleCore";

export function receiptPriceCoverage(rows: ReceiptOnSaleRow[], items: {
  goodsKey: string; state: string; fixedPriceCodes?: string[]; candidate: { options: { barcode: string }[] };
  transmission: { completionBasis?: string; result?: string } | null;
}[]) {
  const byCode = new Map<string, Map<string, boolean | "fixed">>();
  for (const item of items) {
    const sent = item.state === "TRANSMITTED" && item.transmission?.completionBasis === "SHOPLING_SUBMIT" &&
      item.transmission.result === "SHOPLING_PRICE_OPTION_SUBMITTED";
    for (const option of item.candidate.options) {
      const prices = byCode.get(option.barcode) ?? new Map<string, boolean | "fixed">();
      prices.set(item.goodsKey, item.state === "HELD" && item.fixedPriceCodes?.includes(option.barcode) ? "fixed" : sent);
      byCode.set(option.barcode, prices);
    }
  }
  return rows.map(row => {
    const expected = row.expectedGoodsKeys ?? [];
    const prices = byCode.get(row.barcode);
    const missing = expected.filter(key => !prices?.has(key));
    const pending = expected.filter(key => prices?.get(key) === false);
    const complete = row.state === "ACCEPTED" && expected.length > 0 && !missing.length && !pending.length;
    const fixed = expected.some(key => prices?.get(key) === "fixed");
    return { barcode: row.barcode, complete, message: complete ? (fixed ? "판매중·옵션 접수 완료 · 기존 판매가 유지" : "판매중·가격·옵션 송신 완료") :
      row.state !== "ACCEPTED" ? row.message : !expected.length ? "판매중 접수의 상품 목록 확인 필요" :
      [missing.length ? "가격 연결 확인 " + missing.join(", ") : "",
       pending.length ? "가격·옵션 송신 대기 " + pending.join(", ") : ""].filter(Boolean).join(" · ") };
  });
}
