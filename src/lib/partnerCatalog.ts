export const seasons = ["봄", "여름", "가을", "겨울"] as const;
export const documentKinds = ["식검", "KC", "기타"] as const;
export type Season = (typeof seasons)[number];
export type Kind = (typeof documentKinds)[number];
export type Proof = { id: string; model: string; kind: Kind; number: string; file: boolean; visible: boolean };
export type Sku = { model: string; title: string; b: string; name: string };
export type Variant = { b: string; name: string; amount: number; extra: number };
export type Choice = { code:string; b:string };
export type Listing = { code: string; base: number; variants: Variant[]; minimum?: number; checked: string; optionMenu?: boolean };
export type Signal = { season: Season | null; peak: number | null; trend: "상승" | "보합" | "하락" | null };
export type Product = Signal & {
  image?: string;
  observed?: { season: Season; peak: number; first: string; last: string };
  model: string; title: string; options: boolean; listings: Listing[]; store: Listing | null;
  compare: { wholesale: number; retail: number } | null; focusB?:string; stores?:Listing[];
};
export type DocumentTarget = { model: string; title: string };
export type Progress = { step: string; done: number; total: number; since: string; running: boolean };
export type Catalog = {
  memberEmail?:string;
  items: Product[]; proofs: Proof[]; checked: string | null; months: string[];
  admin?: {
    progress: Progress | null; models: DocumentTarget[];
    counts: Record<string, number>; missing: string[]; automatic:boolean;
    nextRun?:string; lastStatus?:string; lastAutomatic?:string;
  };
};
export const modelPattern = /^(?:[A-Z]{2,8}[0-9]{2,8}(?:-[0-9]+)?|LEGACY-B[A-Z]{2}\d+-\d+)$/;
export const bPattern = /^B[A-Z]{2}\d+-\d+$/;
export const codePattern = /^[1-9]\d{0,13}$/;
export const clean = (v: unknown) => String(v ?? "").normalize("NFKC").trim();
export const norm = (v: unknown) => clean(v).toLowerCase().replace(/\s+/g, "");
export const optionValue = (v: string) => v.split(/\s*\/\s*/).map(x => x.replace(/^[^:]{1,30}:\s*/, "").trim()).join(" / ");
export const optionKey = (v: string) => norm(optionValue(v)).replaceAll("/", "");
export const single = (v: string) => ["", "단품", "기본", "단일", "옵션없음"].includes(optionKey(v));
export const money = (n: number) => n.toLocaleString("ko-KR") + "원";
const guideKey="partner-catalog:guide-until";
export const guidePeriod=7*24*60*60*1000;
export function guideHidden(now=Date.now()) {
  try {
    const until=Number(localStorage.getItem(guideKey));
    return Number.isSafeInteger(until) && until>now && until<=now+guidePeriod;
  } catch { return false }
}
export function saveGuideChoice(hide:boolean,now=Date.now()) {
  try {
    if (!hide) localStorage.removeItem(guideKey);
    else if (!guideHidden(now)) localStorage.setItem(guideKey,String(now+guidePeriod));
    return true;
  } catch { return false }
}
export function bestVariants(listings:Listing[]) {
  const result=new Map<string,{code:string;variant:Variant}>();
  for (const l of listings) for (const variant of l.variants) {
    if (variant.amount < (result.get(variant.b)?.variant.amount ?? Infinity))
      result.set(variant.b,{code:l.code,variant});
  }
  return Array.from(result.values()).sort((a,b)=>a.variant.amount-b.variant.amount);
}
export function retailFor(p:Product,v:Variant) {
  const candidate = (p.stores ?? (p.store ? [p.store] : [])).flatMap(l=>
    l.variants.filter(t=>t.b===v.b && optionKey(t.name)===optionKey(v.name)).map(t=>({listing:l,variant:t})));
  return candidate.sort((a,b)=>a.variant.amount-b.variant.amount)[0];
}
export function copyChoice(p:Product):Choice | undefined {
  const first=bestVariants(p.listings).find(({variant})=>
    (!p.focusB || p.focusB===variant.b) && retailFor(p,variant));
  return first && {code:first.code,b:first.variant.b};
}
// Keep a selection across a new publication only if it is still the same offer.
export function keepChoices(before:Product[],after:Product[],picked:Record<string,Choice>) {
  function offer(items:Product[], model:string, choice:Choice) {
    const p=items.find(item=>item.model===model);
    const v=p?.listings.find(l=>l.code===choice.code)?.variants.find(v=>v.b===choice.b);
    if (!p || !v) return;
    const shop=retailFor(p,v);
    if (shop) return JSON.stringify([v.name,v.amount,shop.listing.code,shop.variant.amount]);
  }
  return Object.fromEntries(Object.entries(picked).filter(([model,choice])=>{
    const current=offer(after,model,choice);
    return !!current && current===offer(before,model,choice);
  }));
}
export const priceRange = (prices: number[]) => {
  if (!prices.length) return "확인 필요";
  const lo = Math.min(...prices), hi = Math.max(...prices);
  return lo === hi ? money(lo) : money(lo) + " ~ " + money(hi);
};
export function saving(pair: Product["compare"]) {
  if (!pair || ![pair.wholesale, pair.retail].every(n => Number.isSafeInteger(n) && n > 0)) return null;
  const diff = pair.wholesale - pair.retail;
  const rate = Math.abs(diff * 100 / pair.wholesale);
  const ratio = (rate < 0.01 && diff ? "0.01% 미만" : rate.toLocaleString("ko-KR", { maximumFractionDigits: 2 }) + "%");
  return { diff, label: diff ? ratio + (diff > 0 ? " 저렴" : " 높음") : "동일가" };
}
export function registration(peak: number) {
  return ((peak + 9) % 12 + 1) + "월";
}
export function urls(code: string, shop?: string) {
  if (!codePattern.test(code)) throw Error("INVALID_LISTING");
  return {
    도매꾹: "https://domeggook.com/" + code, 도매매: "https://domeme.domeggook.com/s/" + code,
    자사몰: shop && codePattern.test(shop) ? "https://dosomesaurus.com/product/detail.html?product_no=" + shop : null,
  };
}
export type Filter = {
  q: string; kind: string; season: string; options: string; store: boolean; cheap: boolean;
  low: string; high: string; order: string;
};
export const initialFilter: Filter = { q: "", kind: "", season: "", options: "", store: false, cheap: false, low: "", high: "", order: "" };
export function filterCatalog(data: Catalog, f: Filter) {
  const keys = clean(f.q).split(/\s+/).map(norm);
  const certified = new Set(data.proofs.filter(d => d.visible && (f.kind === "전체" || d.kind === f.kind)).map(d => d.model));
  const lo = f.low ? Number(f.low) : 0, hi = f.high ? Number(f.high) : Infinity;
  const found = data.items.flatMap(p => {
    if (f.season && (p.season ?? p.observed?.season) !== f.season || f.options && p.options !== (f.options === "옵션 있음") ||
        f.kind && !certified.has(p.model)) return [];
    const matches = bestVariants(p.listings).filter(({code,variant:v}) => {
      const retail=retailFor(p,v);
      const price = f.store ? retail?.variant.amount : v.amount;
      const fields = [p.model, p.title, retail?.listing.code, code, v.b, v.name].map(norm);
      if (f.cheap && (!retail || retail.variant.amount>=v.amount)) return false;
      return price !== undefined && price >= lo && price <= hi && keys.every(k => fields.some(value => value.includes(k)));
    });
    if (!matches.length) return [];
    const {code,variant:ref}=matches.find(m=>retailFor(p,m.variant)) ?? matches[0];
    const first=p.listings.find(l=>l.code===code)!;
    const retail=retailFor(p,ref);
    const compare = retail ? { wholesale: ref.amount, retail: retail.variant.amount } : null;
    return [{ ...p, compare, store:retail?.listing??p.store, focusB:ref.b, listings: [first, ...p.listings.filter(l=>l!==first)] }];
  });
  if (f.order) {
    const price = (p: Product) => Math.min(...(f.store ? p.store! : p.listings[0]).variants.map(v => v.amount).filter(x=>x>=lo && x<=hi));
    found.sort((a,b) => (price(a)-price(b))*(f.order === "낮은 가격순" ? 1 : -1));
  }
  return found;
}
