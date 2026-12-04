import { createHash } from "node:crypto";

type Target = { barcode: string; receiptId: string; quantity: number; receivedAt: number };
export type StockKey = { key: string; multi: boolean };
export type ManualStage = "parent" | "options" | "price" | "pricedOptions" | "complete";
export type ManualEvent = {
  type: string; scope: string; barcode?: string; key?: string; products?: StockKey[];
  fingerprint?: string; occurredAt?: string;
};
export function manualHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function receiptScope(draftId: string, targets: Target[]) {
  return manualHash(["receipt-manual-parent-first-v1", draftId, targets.map(t => [t.barcode, t.receiptId, t.quantity, t.receivedAt]).sort(([a],[b]) => String(a).localeCompare(String(b)))]);
}
export function manualStockPlan(codes: string[], events: ManualEvent[]) {
  const products = new Map<string, boolean>();
  const pending: string[] = [];
  for (const barcode of codes) {
    const rows = events.find(e => e.type === "indexed" && e.barcode === barcode)?.products;
    if (!rows?.length) { pending.push(barcode); continue; }
    for (const row of rows) {
      products.set(row.key, Boolean(products.get(row.key) || row.multi));
      if (!events.some(e => e.type === "saved" && e.barcode === barcode && e.key === row.key)) pending.push(barcode);
    }
  }
  const sorted = [...products].sort(([a],[b]) => a.localeCompare(b));
  return { pending: [...new Set(pending)], keys: sorted.map(([key]) => key), optionKeys: sorted.filter(([,multi]) => multi).map(([key]) => key) };
}
type PriceItem = { goods_key: string; state: string; fixed_price_codes?: string[]; plan: { fingerprint: string; targets: { mallKey: string | null }[] } | null };
export function manualPricePlan(items: PriceItem[]) {
  const groups = new Map<string,string[]>();
  const held: string[] = [];
  const waiting: string[] = [];
  for (const item of items) {
    if (item.fixed_price_codes?.length || item.state === "TRANSMITTED") continue;
    if (item.state==="HELD" && item.plan?.targets.length && "writes" in item.plan && Array.isArray(item.plan.writes) && !item.plan.writes.length) { waiting.push(item.goods_key); continue; }
    if (["BLOCKED","HELD"].includes(item.state)) { held.push(item.goods_key); continue; }
    if (item.state !== "VERIFIED" || !item.plan) { waiting.push(item.goods_key); continue; }
    const malls = [...new Set(item.plan.targets.flatMap(t => t.mallKey ? [t.mallKey] : []))].sort().join(",");
    if (!malls) { held.push(item.goods_key); continue; }
    groups.set(malls,[...(groups.get(malls) ?? []),item.goods_key]);
  }
  const fingerprint = manualHash(items.map(i=>[i.goods_key,i.state,i.plan?.fingerprint ?? "",[...(i.fixed_price_codes ?? [])].sort()]).sort(([a],[b])=>String(a).localeCompare(String(b))));
  return { groups: [...groups].map(([malls,keys])=>({malls:malls.split(","),keys:keys.sort()})), held, waiting, fingerprint };
}
export function manualProgress(scope: string, codes: string[], events: ManualEvent[], items: PriceItem[], hasRun: boolean) {
  const logs = events.filter(e=>e.scope === scope);
  const stock = manualStockPlan(codes,logs), prices = manualPricePlan(items);
  const covered = new Set(items.map(i=>i.goods_key));
  const missingKeys = hasRun ? stock.keys.filter(key => !covered.has(key)) : [];
  prices.held.push(...missingKeys);
  const stockHash = manualHash([scope,stock.keys,stock.optionKeys]);
  const priceHash = manualHash([stockHash,prices.fingerprint,prices.held.slice().sort()]);
  const seen = (stage: ManualStage, hash: string) => logs.some(e=>e.type === stage && e.fingerprint === hash);
  const parentReceipt=logs.find(e=>e.type==="parent" && e.fingerprint===stockHash);
  const parent=!!parentReceipt;
  const optionsHash=manualHash([stockHash,"after-parent",parentReceipt?.occurredAt]);
  const options=!stock.optionKeys.length || (parent && seen("options",optionsHash));
  const saleReady = !!codes.length && !stock.pending.length && parent && options;
  const price = !prices.groups.length || seen("price",priceHash);
  const pricedOptions = !prices.groups.length || seen("pricedOptions",priceHash);
  const normalDone = saleReady && hasRun && !missingKeys.length && !prices.waiting.length && price && pricedOptions && seen("complete",priceHash);
  const externalHash=manualHash([scope,prices.fingerprint,"operator-worksheet"]);
  const externalReady = !!codes.length && hasRun && items.length > 0 && !missingKeys.length && !prices.waiting.length;
  const externalDone = externalReady && logs.some(e=>e.type === "externalComplete" && e.fingerprint === externalHash);
  const next: ManualStage | null = !codes.length || normalDone || externalDone || stock.pending.length ? null
    : !parent ? "parent" : !options ? "options" : !hasRun || prices.waiting.length ? null : !price ? "price" : !pricedOptions ? "pricedOptions" : missingKeys.length ? null : "complete";
  const nextHash=next==="parent"?stockHash:next==="options"?optionsHash:priceHash;
  return { scope,stock,prices,missingKeys,externalHash,externalReady,nextHash,parent,options,saleReady,price,pricedOptions,done:normalDone || externalDone, externalDone, next, stockHash,priceHash,hasRun };
}
