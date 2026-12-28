import {
  bPattern, clean, codePattern, modelPattern, optionKey, optionValue, seasons, single,
  type Listing, type Product, type Signal, type Sku, type Variant,
} from "./partnerCatalog.ts";
import type { StorefrontLink, StorefrontObservation } from "./receiptMarketObservation";
import { normalizeShoplingBcode } from "./shopling/shoplingBcodeIndexCore.ts";
import { withdrawnReceiptGroup } from "./receiptMarketUsage.ts";

type MasterRow = {
  barcode: string; modelNo?: string | null; productName: string; optionName?: string | null;
  skuActive?: boolean; productStatus?: string | null;
};
export type Hit = { b: string; label: string; active: boolean; splitName?:string };
export type Goods = { key: string; model: string; hits: Hit[] };
export type Offer = { model: string; link: StorefrontLink; listing: Listing };
type Row = Record<string, unknown>;
export type Month = { month: string; units: Record<string, number> };
export const dome = "SMALL_00069", cafe = "SMALL_00014";
export function masterIndex(rows: MasterRow[]) {
  const all = new Map<string, Sku>();
  const ambiguous = new Set<string>();
  for (const r of rows) {
    if (r.skuActive === false || !["ACTIVE", "LAUNCHING"].includes(clean(r.productStatus).toUpperCase())) continue;
    const model = clean(r.modelNo).toUpperCase(), b = normalizeShoplingBcode(r.barcode);
    if (!bPattern.test(b)) continue;
    if (all.has(b) || !modelPattern.test(model) || !clean(r.productName)) ambiguous.add(b);
    all.set(b, { model, title: clean(r.productName), b, name: clean(r.optionName) });
  }
  for (const b of ambiguous) all.delete(b);
  return { skus: [...all.values()], ambiguous: ambiguous.size };
}

// Never assign a sibling's B code via the product-level seller code or option order.
export function catalogGoods(rows: Row[], skus: Sku[]) {
  const index = new Map(skus.map(s => [s.b, s]));
  const skuCounts = new Map<string,number>();
  for (const sku of skus) skuCounts.set(sku.model, (skuCounts.get(sku.model) ?? 0) + 1);
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = clean(row.goods_key);
    if (!codePattern.test(key)) throw Error("CATALOG_INVALID_KEY");
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  let unmatched = 0;
  const goods: Goods[] = [];
  for (const [key, group] of groups) {
    const first = group[0];
    if (first.sale_status !== "B" || withdrawnReceiptGroup(first.prod_group) ||
        /(?:소매|도매\s*5|로켓배송)/.test(clean(first.prod_group))) continue;
    const hits: Hit[] = [], models = new Set<string>();
    let conflict = false;
    for (const row of group) {
      const b = normalizeShoplingBcode(row.optPtnOptCd);
      const sku = index.get(b), active = row.optStatus === "B";
      const declared = clean(row.model_no).toUpperCase();
      if (!sku || row.sale_status !== "B" || (modelPattern.test(declared) && sku.model !== declared)) {
        if (active) conflict = true;
        continue;
      }
      const label = optionValue(clean(row.optionName));
      if (active && (!label || /^옵션 \d+$/.test(label) || hits.some(x => x.active && x.b === b))) conflict = true;
      if (active) models.add(sku.model);
      // Shopling also publishes individual colours as separate single-item pages.
      const splitName = single(label) && (skuCounts.get(sku.model) ?? 0)>1 && !single(sku.name)
        ? optionValue(sku.name) : undefined;
      hits.push({ b, active, label, splitName });
    }
    if (conflict || models.size > 1) { unmatched++; continue }
    if (models.size === 1) goods.push({ key, model: [...models][0], hits });
  }
  return { goods, unmatched };
}
export function uniqueLinks(links: StorefrontLink[], goods: Goods[], accounts: Set<string>) {
  const known = new Set(goods.map(r => r.key));
  const accepted = new Map<string, StorefrontLink>(), conflicts = new Set<string>();
  for (const link of links) {
    if (!known.has(link.key) || !accounts.has(link.mall + "/" + link.account) || !codePattern.test(link.code)) continue;
    const id = link.mall + "/" + link.code, prior = accepted.get(id);
    if (prior && (prior.key !== link.key || prior.account !== link.account)) conflicts.add(id);
    accepted.set(id, link);
  }
  for (const id of conflicts) accepted.delete(id);
  return [...accepted.values()];
}
export function matchOffer(g: Goods, o: StorefrontObservation): Offer | null {
  const link = o.link, base = o.base;
  if (g.key !== link.key || !codePattern.test(link.code) || o.state !== "observed" || !o.onSale ||
      !base || !Number.isSafeInteger(base) || base <= 0 || ![cafe,dome].includes(link.mall) ||
      (link.mall === dome && (o.pack !== 1 || !o.stock || o.stock < (o.minimumQuantity ?? 1)))) return null;
  const active = g.hits.filter(h => h.active);
  const variants: Variant[] = [];
  for (const h of active) {
    let extra = 0;
    if (o.options?.length) {
      const key = optionKey(h.label);
      const options = o.options.filter(x => optionKey(x.name) === key || (single(x.name) && single(h.label)));
      if (options.length !== 1 || !options[0].available ||
          g.hits.filter(other => optionKey(other.label) === key).length !== 1) continue;
      extra = options[0].surcharge;
    } else if (g.hits.length !== 1 || !single(h.label)) {
      // An unqualified base price cannot prove an individual option price.
      continue;
    }
    if (Number.isSafeInteger(extra) && Number.isSafeInteger(base + extra) && base + extra > 0)
      variants.push({ b: h.b, name: h.splitName || (single(h.label) ? "단품" : h.label), extra, amount: base + extra });
  }
  if (!variants.length) return null;
  variants.sort((a,b) => a.amount - b.amount || a.b.localeCompare(b.b));
  return { model: g.model, link, listing: { code: link.code, base, variants, minimum: o.minimumQuantity, checked: o.checkedAt,
    ...(link.mall===cafe ? {optionMenu:!!o.options?.length} : {}) } };
}

export function monthlyTotals(report: {month:string; through:string; quality:{ordersRead:number}; days:{bcode:string;day:string;orderUnits:number}[]}, end: string): Month {
  if (report.through !== end || report.month !== end.slice(0,7) || !(report.quality.ordersRead > 0))
    throw Error("SALES_INCOMPLETE");
  const units: Record<string, number> = {};
  for (const d of report.days) {
    if (d.day.slice(0,7) !== report.month || d.day > end || !Number.isSafeInteger(d.orderUnits) || d.orderUnits < 0)
      throw Error("SALES_INVALID");
    const b = normalizeShoplingBcode(d.bcode);
    if (bPattern.test(b)) units[b] = (units[b] ?? 0) + d.orderUnits;
  }
  return { month: report.month, units };
}
export function seasonSignal(months: Month[], codes: string[]): { signal: Signal; rank: number; observed?: Product["observed"] } {
  const signal: Signal = { season: null, peak: null, trend: null };
  const unique = [...new Set(codes)];
  const rows = months.map(m => ({
    label: m.month,
    month: Number(m.month.slice(5)),
    index: Number(m.month.slice(0,4))*12 + Number(m.month.slice(5)),
    qty: unique.reduce((n,b) => n + (m.units[b] ?? 0), 0)
  })).sort((a,b) => a.index - b.index);
  const sum = (a: typeof rows) => a.reduce((n,x) => n+x.qty,0);
  const consecutive = (n: number) => rows.length >= n && rows.slice(-n).every((v,i,a) => !i || v.index === a[i-1].index+1);
  const recent = sum(rows.slice(-3)), previous = sum(rows.slice(-6,-3));
  if (consecutive(6) && recent + previous >= 12) {
    signal.trend = recent > previous * 1.2 ? "상승" : previous > recent * 1.2 ? "하락" : "보합";
  }
  // A short archive can compare completely observed seasons, never infer missing months.
  // Keep this separate from the annual recommendation and expose no quantities.
  if (rows.length >= 6 && rows.length < 12 && consecutive(rows.length)) {
    const complete = rows.flatMap((r,i) => {
      if (r.month % 3 !== 0 || i+3>rows.length) return [];
      const series=rows.slice(i,i+3);
      return [{ season:seasons[(r.month/3)-1], series, total:sum(series) }];
    }).sort((a,b)=>b.total-a.total);
    const [top,second]=complete;
    if (second && second.total > 0 && top.total >= 12 && top.total >= second.total*1.5 &&
        top.series.filter(r=>r.qty>0).length>=2) {
      const average=complete.reduce((n,s)=>n+s.total,0)/(complete.length*3);
      const peak=top.series.find(r=>r.qty>=average)!.month;
      const ordered=complete.flatMap(s=>s.series).sort((a,b)=>a.index-b.index);
      return { signal, rank:top.total, observed:{season:top.season,peak,first:ordered[0].label,last:ordered.at(-1)!.label} };
    }
  }
  if (rows.length !== 12 || !consecutive(12) || sum(rows)<12 || rows.filter(r=>r.qty>0).length < 3)
    return { signal, rank: recent };
  const groups = seasons.map((season,i) => {
    const series = rows.filter(r => Math.floor(((r.month+9)%12)/3) === i);
    return { season, series, total: sum(series) };
  }).sort((a,b) => b.total-a.total);
  const top = groups[0];
  if (top.total > groups[1].total && top.total >= sum(rows)*0.35 && top.series.filter(x=>x.qty>0).length >= 2) {
    signal.season = top.season;
    // Use the first strong month in the winning season. Winter begins in December.
    signal.peak = top.series.sort((a,b) => a.month%12 - b.month%12)
      .find(r => r.qty >= sum(rows)/12)!.month;
  }
  return { signal, rank: signal.season ? top.total : recent };
}
function ordered(a: Listing, b: Listing) {
  return a.variants[0].amount-b.variants[0].amount || b.variants.length-a.variants.length || a.code.localeCompare(b.code);
}
function equivalent(a: Variant,b: Variant) {
  return a.b === b.b && optionKey(a.name) === optionKey(b.name);
}
export function assemble(skus: Sku[], months: Month[], offers: Offer[], lastClosed?: string): Product[] {
  const groups = new Map<string, Offer[]>();
  for (const o of offers) {
    const set = groups.get(o.model) ?? [];
    set.push(o); groups.set(o.model, set);
  }
  const result: { item: Product; rank: number }[] = [];
  for (const [model, group] of groups) {
    const master = skus.filter(s => s.model === model);
    if (!master.length) continue;
    const seen = new Set<string>();
    const candidates = group.filter(o=>o.link.mall===dome).map(o=>o.listing).sort(ordered);
    const best = new Map<string,{price:number; listing:Listing}>();
    for (const listing of candidates) for (const v of listing.variants) {
      if (v.amount<(best.get(v.b)?.price??Infinity)) best.set(v.b,{price:v.amount,listing});
      seen.add(v.b);
    }
    const listings = candidates.filter(l=>l.variants.some(v=>best.get(v.b)?.listing===l));
    if (!listings.length) continue;
    const ref = listings[0].variants[0];
    const aligned = (l: Listing) => l.variants.some(v=>equivalent(ref,v));
    const stores = group.filter(o=>o.link.mall===cafe).map(o=>o.listing)
      .filter(l=>l.variants.some(v=>listings.some(x=>x.variants.some(t=>equivalent(v,t)))))
      .sort((a,b)=>Number(aligned(b))-Number(aligned(a)) || ordered(a,b));
    const store = stores[0] ?? null;
    const same = store?.variants.find(v => equivalent(ref,v));
    const compare = same ? { wholesale: ref.amount, retail:same.amount } : null;
    const {signal,rank,observed} = seasonSignal(months, master.map(s=>s.b));
    const current = !lastClosed || months.some(m => m.month === lastClosed);
    if (!current) signal.trend = null;
    result.push({rank,item:{ model, title:master[0].title, listings, store, stores, compare, ...(current && observed ? {observed} : {}),
      options: seen.size>1 || listings.some(l=>l.variants.some(v=>!single(v.name))), ...signal }});
  }
  // Only the derived trend, recommended month and ordering leave the server.
  return result.sort((a,b)=>b.rank-a.rank || a.item.model.localeCompare(b.item.model)).map(r=>r.item);
}
