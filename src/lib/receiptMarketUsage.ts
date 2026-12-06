// Keep the original Shopling linkage for identity and history. Only operating markets receive work.
export function withdrawnReceiptGroup(value: unknown) {
  const group = String(value ?? "").normalize("NFKC").replace(/\s+/g," ").trim();
  if (/^(?:실재고\s*)?소매\s*3(?:번)?(?:\s*\(SBF 무료배송도 있음\))?$/.test(group)) return "소매3";
  return group === "마켓 로켓배송" ? "로켓배송" : null;
}

export const unusedReceiptMarketReason = "운영 제외 마켓 · TEMU";
export const receiptMarketInUse = (mall:string) => mall !== "SMALL_00191";

export function receiptLinkScope<T extends {key:string; mall:string}>(all:T[]) {
  const active = all.filter(l=>receiptMarketInUse(l.mall));
  const activeKeys = new Set(active.map(l=>l.key));
  const unusedOnly = new Set(all.filter(l=>!receiptMarketInUse(l.mall) && !activeKeys.has(l.key)).map(l=>l.key));
  return {active,unusedOnly};
}
