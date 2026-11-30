type Row = { orderNo: string; matched: boolean; nativeCost: boolean; refundCheck: boolean };
export type OrderReview = { sourceHash: string; rows: Row[] };

export function checkedOrderReview(input: unknown, orderNos: (string | undefined | null)[]): OrderReview {
  const value = input as Partial<OrderReview> | null;
  const expected = new Set(orderNos);
  if (!value || typeof value.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(value.sourceHash) ||
      !Array.isArray(value.rows) || !expected.size || value.rows.length !== expected.size) throw new Error("ORDER_REVIEW_SCOPE");
  const rows = value.rows.map(row => {
    if (!row || typeof row.orderNo !== "string" || !row.orderNo || !expected.delete(row.orderNo) ||
        [row.matched, row.nativeCost, row.refundCheck].some(flag => typeof flag !== "boolean")) throw new Error("ORDER_REVIEW_SCOPE");
    return { orderNo: row.orderNo, matched: row.matched, nativeCost: row.nativeCost, refundCheck: row.refundCheck };
  });
  return { sourceHash: value.sourceHash, rows: rows.sort((a, b) => a.orderNo.localeCompare(b.orderNo)) };
}
