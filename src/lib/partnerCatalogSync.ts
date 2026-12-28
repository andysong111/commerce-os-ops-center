import { loadProductPlanningSnapshot } from "./productDecisionLiveRefresh";
import { kstDay, periodMonths, monthRange } from "./bcodeSalesClaims";
import { loadBcodeSalesClaimsMonth } from "./bcodeSalesClaimsReport";
import { ShoplingReadClient, shoplingReadConfigFromEnv, splitShoplingDateRange } from "./shopling/shoplingReadClient";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "./productGroupMarketRegistry";
import { readPartnerMarkets } from "./receiptUniverseMarkets";
import { readReceiptStorefront, type StorefrontLink } from "./receiptMarketObservation";
import { readPublicOffer, marketProductUrl } from "./receiptUniverseMarketOffer";
import { urls, type Product, type Progress, type Sku } from "./partnerCatalog";
import {
  assemble, cafe, dome, catalogGoods, matchOffer, masterIndex, monthlyTotals, uniqueLinks,
  type Goods, type Month, type Offer,
} from "./partnerCatalogBuild";
import { cafeObservation, domemeObservation, fresh, sameListing, sameRetail, selection } from "./partnerCatalogVerify";

type Reference = { link: StorefrontLink; goods: Goods };
export type Published = {
  automatic?:boolean;
  items:Product[]; refs:Reference[]; checked:string; months:string[]; missing:string[];
  counts:Record<string,number>;
};
export type Work = {
  scheduled?:boolean;
  phase: "sales"|"goods"|"links"|"verify"|"done"; cursor:number; since:string; today:string;
  skus:Sku[]; months:string[]; totals:Month[]; missing:string[];
  goods:Goods[]; links:StorefrontLink[]; offers:Offer[]; counts:Record<string,number>;
};
const targets = new Set(PRODUCT_GROUP_MARKET_REGISTRY.filter(m =>
  m.productGroupType === "도매" && [dome,cafe].includes(m.mallKey)).map(m => m.mallKey+"/"+m.accountIdLabel));
const storeAccount = PRODUCT_GROUP_MARKET_REGISTRY.find(m=>m.productGroupType==="도매" && m.mallKey===cafe)?.accountIdLabel;
function ranges(today:string) {
  const configured = process.env.SHOPLING_BCODE_CATALOG_START_DATE || "2000-01-01";
  return splitShoplingDateRange(configured < "2000-01-01" ? configured : "2000-01-01", today, 85);
}
export async function startWork():Promise<Work> {
  const today = kstDay(), since = new Date().toISOString();
  const { skus, ambiguous } = masterIndex((await loadProductPlanningSnapshot()).products);
  if (!skus.length) throw Error("MASTER");
  const months = periodMonths(today.slice(0,7),13).slice(0,-1);
  return { phase:"sales", cursor:0, today, since, skus, months, totals:[], missing:[],
    goods:[], links:[], offers:[], counts:{ ambiguous, unmatched:0, excluded:0, master:new Set(skus.map(s=>s.model)).size } };
}
export function progress(w:Work):Progress {
  const [step,total] = ({
    sales:["월별 주문 확인",w.months.length],
    goods:["샵플링 상품 조회",ranges(w.today).length],
    links:["마켓 상품번호 연결",w.goods.length],
    verify:["실제 판매 페이지 확인",w.links.length],
    done:["확인 완료",w.links.length],
  } as const)[w.phase];
  return { step,total,done:w.cursor,since:w.since,running:w.phase !== "done" };
}
async function observe({link,goods}:Reference) {
  const result = link.mall === cafe ?
    await readPublicOffer(link,marketProductUrl(link),cafeObservation) : await readReceiptStorefront(link);
  if (result.holdMarket) throw Error("HOLD");
  const offer = matchOffer(goods,result);
  if (!offer || link.mall !== dome) return offer;
  const partner = await readPublicOffer(link,urls(link.code).도매매,domemeObservation);
  if (partner.holdMarket) throw Error("HOLD");
  return partner.onSale ? offer : null;
}
export async function advance(w:Work):Promise<Published | null> {
  if (!fresh(w.since)) throw Error("EXPIRED");
  const config = shoplingReadConfigFromEnv(process.env);
  const next = (phase:Work["phase"]) => { w.phase=phase; w.cursor=0 };
  if (w.phase === "sales") {
    const month = w.months[w.cursor];
    try {
      const report = await loadBcodeSalesClaimsMonth(month);
      w.totals.push(monthlyTotals(report,monthRange(month,w.today).end));
    } catch {
      // Missing history must not be interpreted as zero sales.
      w.missing.push(month);
    }
    if (++w.cursor >= w.months.length) next("goods");
  } else if (w.phase === "goods") {
    const client = new ShoplingReadClient(config), list = ranges(w.today), started = Date.now();
    for (const range of list.slice(w.cursor,w.cursor+6)) {
      const rows = await client.read("products",range,{productSearchType:"등록일",verifyProductList:true});
      const batch = catalogGoods(rows,w.skus);
      w.counts.unmatched += batch.unmatched;
      w.goods.push(...batch.goods);
      ++w.cursor;
      if (Date.now()-started>15000) break;
    }
    if (w.cursor === list.length) {
      if (!w.goods.length || new Set(w.goods.map(g=>g.key)).size !== w.goods.length) throw Error("GOODS");
      next("links");
    }
  } else if (w.phase === "links") {
    const keys = w.goods.slice(w.cursor,w.cursor+40).map(g=>g.key);
    w.links.push(...await readPartnerMarkets(config,keys));
    w.cursor += keys.length;
    if (w.cursor === w.goods.length) {
      w.links = uniqueLinks(w.links,w.goods,targets);
      if (!w.links.some(l=>l.mall===dome)) throw Error("LINKS");
      next("verify");
    }
  } else if (w.phase === "verify") {
    const byKey = new Map(w.goods.map(g=>[g.key,g]));
    const started = Date.now();
    for (let batch=0; batch<6 && w.cursor<w.links.length; batch++) {
      const rows = w.links.slice(w.cursor,w.cursor+3);
      const offers = await Promise.all(rows.map(link=>observe({link,goods:byKey.get(link.key)!})));
      for (const o of offers) {
        if (o) w.offers.push(o);
        else w.counts.excluded++;
      }
      w.cursor += rows.length;
      if (Date.now()-started>18000) break;
    }
    if (w.cursor === w.links.length) {
      const items = assemble(w.skus,w.totals,w.offers,w.months.at(-1));
      if (!items.length) throw Error("EMPTY");
      const codes = new Set(items.flatMap(p=>p.listings.map(l=>l.code)));
      const refs = w.links.filter(l=>l.mall===dome && codes.has(l.code)).map(link=>({link,goods:byKey.get(link.key)!}));
      w.phase="done";
      return {items,refs,checked:new Date().toISOString(),months:w.totals.map(m=>m.month),
        missing:w.missing,counts:{...w.counts,checked:w.links.length,accepted:items.length}};
    }
  } else throw Error("EXPIRED");
  return null;
}

// Client values select published entries only. No user-supplied URL, price, B code or account is trusted.
export async function checkSelection(published:Published, requested:unknown) {
  const selected = selection(published.items,requested);
  const codes:string[] = [], failed:string[] = [];
  for (let i=0; i<selected.length; i+=3) {
    const rows = selected.slice(i,i+3);
    const result = await Promise.all(rows.map(async ({model,listing,retail})=>{
      const ref = published.refs.find(r=>r.link.mall===dome && r.link.code===listing.code && r.goods.model===model);
      if (!ref || !retail || !fresh(retail.listing.checked) || !storeAccount) return false;
      const shop:StorefrontLink={id:model,key:model,code:retail.listing.code,mall:cafe,account:storeAccount};
      const address=marketProductUrl(shop);
      if (!address) return false;
      const [live,store]=await Promise.all([observe(ref),readPublicOffer(shop,address,cafeObservation)]);
      if (store.holdMarket) throw Error("HOLD");
      return live && sameListing(listing,live.listing) && sameRetail(retail.listing,retail.variant,store);
    }));
    rows.forEach(({model,listing},j)=>result[j] ? codes.push(listing.code) : failed.push(model));
  }
  return {codes,failed};
}
