import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { RemainingKind } from "./receiptUniverseRemainingFilters";

type Raw = Record<string, unknown>;
const clean = (v: unknown) => String(v ?? "").trim();
const tuple = (...fields: string[]) => fields.every(Boolean) ? JSON.stringify(fields) : "";

export function pickingLineKey(order: unknown, goods: unknown, option: unknown) {
  return tuple(clean(order), clean(goods), clean(option));
}

export type PickReference = { key: string; barcode: string; model: string };
export function snapshotReferences(snapshot: {orderLines?: Raw[]}) {
  if (!Array.isArray(snapshot?.orderLines)) throw Error("업무센터 피킹 스냅샷 파일을 선택하세요.");
  return snapshot.orderLines.flatMap(line => {
    const key = pickingLineKey(line.orderNo, line.productId, line.optionId);
    const barcode = clean(line.barcode);
    return key && /^B[A-Z]{2}\d+-\d+$/.test(barcode) ? [{key, barcode, model:clean(line.modelNo)}] : [];
  });
}

export function rankOrderEvidence(entries: {r: CorrectionRow; kind: RemainingKind}[], orders: Raw[], picks: PickReference[] = [], encode:(key:string)=>string = key=>key, priceWatch:ReadonlySet<string> = new Set()) {
  const byListing = new Map<string, Map<string, Raw>>();
  for (const order of orders) {
    if (clean(order.ord_tp) && clean(order.ord_tp)!=="주문" || /취소|반품|교환/.test(clean(order.ord_status))) continue;
    const listing = tuple(...["prod_id","mall_key","mall_login_id","mall_prod_key"].map(k=>clean(order[k])));
    const line = pickingLineKey(order.ord_no,order.prod_id,order.opt_id);
    if (!listing || !clean(order.ord_no)) continue;
    const group = byListing.get(listing) ?? new Map<string,Raw>();
    group.set(line || JSON.stringify([clean(order.ord_no),clean(order.prod_id),""]),order);
    byListing.set(listing, group);
  }
  const byLine = new Map<string, Set<string>>();
  for (const p of picks) {
    const set = byLine.get(p.key) ?? new Set<string>();
    set.add(p.barcode);
    byLine.set(p.key,set);
  }
  const identities = new Map<string,number>();
  for (const {r} of entries) {
    const key = tuple(r.link.key,r.link.mall,r.link.account,r.link.code);
    identities.set(key,(identities.get(key) ?? 0)+1);
  }
  return entries.map(({r,kind})=>{
    const key = tuple(r.link.key,r.link.mall,r.link.account,r.link.code);
    const ambiguous = identities.get(key)! > 1;
    const lines = !ambiguous ? [...(byListing.get(key)?.values() ?? [])] : [];
    let shipped = 0, pickLines = 0;
    const barcodes = new Set<string>();
    for (const o of lines) {
      if (["발송완료","배송완료"].includes(clean(o.ord_status)) && clean(o.dlvy_no)) shipped++;
      const pick = byLine.get(encode(pickingLineKey(o.ord_no,o.prod_id,o.opt_id)));
      if (pick?.size) { pickLines++; for (const b of pick) barcodes.add(b); }
    }
    const risks = r.details.flatMap(d=>{
      const reference = r.sellerHistory?.find(h=>h.barcode===d.barcode && h.optionId===d.optionId);
      const price = d.current ?? reference?.price;
      if (!price || price <= 0 || !(d.cost>0)) return [];
      const cost = d.cost * (d.units && d.units>0 ? d.units : 1);
      if (price < cost) return ["조회가 원가 미만"];
      if (d.offer && price < d.offer) return ["조회가 정책가 미만"];
      return [];
    });
    return {id:r.link.id,goods:r.link.key,code:r.link.code,mallKey:r.link.mall,name:r.name,market:r.market,account:r.link.account,kind,
      orders:lines.length,shipped,pickLines,barcodes:[...barcodes].sort(),ambiguous,
      risk:risks.includes("조회가 원가 미만") ? "조회가 원가 미만" : risks[0] || (priceWatch.has(r.link.id) ? "이전 옵션가 정책가 미만" : ""),
      codes:r.codes,options:[...new Set(lines.map(o=>clean(o.t_opt_valu)||clean(o.mall_opt_valu)).filter(Boolean))]};
  }).sort((a,b)=>Number(b.risk==="조회가 원가 미만")-Number(a.risk==="조회가 원가 미만") ||
    b.orders-a.orders || Number(!!b.risk)-Number(!!a.risk) || a.id.localeCompare(b.id));
}
