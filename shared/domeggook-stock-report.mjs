export const DOMEGGOOK_RENEWAL_TITLE = "도매꾹 상품 기간연장 및 판매종료 갱신";

function verifiedBatch(stock, maxBefore) {
  if (!Array.isArray(stock?.restored) || !Array.isArray(stock.reconciled)) return null;
  const items = new Set(stock.reconciled);
  for (const entry of stock.restored) {
    if (!Number.isInteger(entry?.before) || entry.before < 0 || entry.before > maxBefore || entry.after !== 9999) return null;
    items.add(entry.itemNo);
  }
  const optionRestored = stock.optionRestored ?? [];
  const optionReconciled = stock.optionReconciled ?? [];
  if (!Array.isArray(optionRestored) || !Array.isArray(optionReconciled) || optionRestored.some(entry =>
    entry?.after !== 9999 || !Number.isInteger(entry.responseCode) || entry.responseCode < 200 || entry.responseCode >= 400)) return null;
  for (const entry of [...optionRestored, ...optionReconciled]) {
    if (!Array.isArray(entry?.codes) || !entry.codes.length || !entry.codes.every(code => typeof code === "string" && /^\d{2,3}(?:_\d{2,3})*$/.test(code))) return null;
    items.add(entry.itemNo);
  }
  for (const itemNo of items) {
    if (typeof itemNo !== "string" || !/^\d{6,12}$/.test(itemNo)) return null;
  }
  if (!items.size && !(Number.isInteger(stock.found) && stock.found >= 0)) return null;
  return [...items];
}

export function verifiedStockItems(receipt) {
  if (receipt?.mode !== "execute") return null;
  const soldOut = verifiedBatch(receipt.soldOut, 0);
  if (!receipt.lowStock) return soldOut;
  const lowStock = verifiedBatch(receipt.lowStock, 1000);
  if (!soldOut?.length && lowStock === null) return null;
  return [...new Set([...(soldOut || []), ...(lowStock || [])])];
}

export function dailyStockLabel(runs) {
  const items = new Set();
  let measured = 0;
  let missing = 0;
  for (const run of runs) {
    if (run.mode !== "execute") continue;
    if (!Array.isArray(run.verifiedStockItemNos)) { missing++; continue; }
    measured++;
    for (const no of run.verifiedStockItemNos) items.add(run.accountId.toLowerCase() + "/" + no);
  }
  if (!measured) return missing ? "9,999개 갱신 기록 없음" : "시험 실행만 있음";
  return `9,999개 갱신 확인 ${items.size}개 상품` + (missing ? " · 일부 실행 기록 없음" : "");
}
