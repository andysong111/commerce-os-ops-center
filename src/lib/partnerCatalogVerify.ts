import { clean, codePattern, modelPattern, optionKey, retailFor, single, urls, type Product, type Listing, type Variant } from "./partnerCatalog.ts";
import type { StorefrontLink, StorefrontObservation } from "./receiptMarketObservation";
import { publicOfferObservation } from "./receiptUniverseMarketOffer.ts";

function visible(html: string) {
  return html.replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g," ").replace(/<[^>]+>/g," ").replace(/&nbsp;|&#160;/gi," ")
    .replace(/&amp;/gi,"&").replace(/\s+/g," ").trim();
}

// Read the main product thumbnail only, never a gallery, advert or seller banner.
export function domemePhoto(html:string) {
  for (const [tag] of html.matchAll(/<img\b[^>]{1,3000}>/gi)) {
    if (!/\s(?:id\s*=\s*["']lThumbImg["']|alt\s*=\s*["']상품 섬네일 이미지["'])/i.test(tag)) continue;
    const src=tag.match(/\ssrc\s*=\s*["']((?:https:)?\/\/cdn\d+\.domeggook\.com\/upload\/item\/[a-z0-9/_-]+_img_\d+(?:\?hash=[a-f0-9]{32})?)["']/i)?.[1];
    if (src) return src.startsWith("//") ? "https:"+src : src;
  }
  return null;
}

// Login-only prices are normal on 도매매. Confirm identity and a purchase signal independently.
export function domemeObservation(link: StorefrontLink, html:string, address:string, checkedAt:string): StorefrontObservation {
  const expected = new URL(urls(link.code).도매매), actual = new URL(address);
  const body = visible(html);
  const number = body.match(/상품\s*번호\s*[:：#]?\s*(\d+)/)?.[1];
  const stock = body.match(/재고\s*수량\s*[:：]?\s*([\d,]+)\s*개/);
  const ok = actual.origin === expected.origin && actual.pathname.replace(/\/$/,"") === expected.pathname &&
    number === link.code && /도소매\s*사우루스/.test(body) && !!stock && Number(stock[1].replaceAll(",","")) > 0 &&
    /구매하기|바로구매|바로 구매/.test(body) && !/판매가 종료된 상품|판매 중지된 상품|판매가 중지|구매할 수 없는 상품|상품을 찾을 수 없|품절된 상품입니다/.test(body);
  return { link, checkedAt, state: ok ? "observed" : "unavailable", onSale:ok };
}

export function cafeObservation(link:StorefrontLink, html:string, address:string, checkedAt:string) {
  const result = publicOfferObservation(link,html,address,checkedAt);
  if (!result.onSale) return result;
  // Only static, independent price labels can identify a Cafe24 option. Never synthesize surcharges.
  const selects = Array.from(html.matchAll(/<select\b[^>]*\bid\s*=\s*["']product_option_id\d+["'][^>]*>([\s\S]*?)<\/select\s*>/gi));
  if (!selects.length) return result;
  if (selects.length !== 1) return { ...result, onSale:false };
  const options = Array.from(selects[0][1].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option\s*>/gi)).flatMap(([,attr,text]) => {
    if (!/\bvalue\s*=\s*["'][^*"' ]+["']/i.test(attr)) return [];
    const label = visible(text).replace(/\s*\[품절\]\s*$/,"");
    const extra = label.match(/\(\s*([+-])\s*([\d,]+)\s*원\s*\)$/);
    const name = label.replace(/\(\s*[+-]\s*[\d,]+\s*원\s*\)$/,"").trim();
    if (!name || /[+-]\s*\d/.test(name)) return [];
    return [{ name, available: !/\bdisabled\b/i.test(attr) && !/품절/.test(text),
      surcharge: extra ? Number(extra[2].replaceAll(",","")) * (extra[1] === "-" ? -1 : 1) : 0 }];
  });
  return { ...result, options, onSale:options.length>0 };
}

// The published store listing already binds the B code to a Cafe24 product.
// Check the current offer for that exact option, including split single-item pages.
export function sameRetail(listing:Listing, variant:Variant, live:StorefrontObservation) {
  if (live.state!=="observed" || !live.onSale || live.link.code!==listing.code ||
      live.base!==listing.base || live.base+variant.extra!==variant.amount) return false;
  if (listing.optionMenu!==undefined && listing.optionMenu!==!!live.options?.length) return false;
  if (!live.options?.length) return listing.variants.length===1 && variant.extra===0;
  const matches=live.options.filter(o=>optionKey(o.name)===optionKey(variant.name) ||
    (single(o.name) && single(variant.name)));
  return matches.length===1 && matches[0].available && matches[0].surcharge===variant.extra;
}

export const maxAge = 36*60*60*1000;
export function fresh(timestamp:string, now = Date.now()) {
  const elapsed = now - Date.parse(timestamp);
  return elapsed >= 0 && elapsed < maxAge;
}
export function sameListing(before: Listing, after: Listing) {
  return before.code === after.code && before.minimum === after.minimum && before.base === after.base &&
    before.variants.length === after.variants.length && before.variants.every(a => after.variants.some(b =>
      b.b === a.b && optionKey(b.name) === optionKey(a.name) && b.amount === a.amount && b.extra === a.extra));
}
export function selection(items:Product[], requested:unknown, now=Date.now()) {
  if (!Array.isArray(requested) || !requested.length || requested.length > 20) throw Error("SELECTION");
  const seen = new Set<string>();
  return requested.map(row => {
    const model = clean(row?.model), code = clean(row?.code);
    const product = items.find(p => p.model === model);
    const listing = product?.listings.find(l => l.code === code);
    const variant = listing?.variants.find(v => v.b===clean(row?.b)) ??
      (row?.b==null && listing?.variants.length===1 ? listing.variants[0] : undefined);
    if (!product || !listing || !variant || !fresh(listing.checked,now) || !modelPattern.test(model) || !codePattern.test(code) ||
      seen.has(model) || seen.has(code)) throw Error("SELECTION");
    seen.add(model); seen.add(code);
    return { model, listing, retail:retailFor(product,variant) };
  });
}
export const maxDocumentBytes = 2 * 1024 * 1024;
export function documentType(bytes:Uint8Array) {
  if (!bytes.length || bytes.length > maxDocumentBytes) throw Error("FILE");
  const has = (values:number[], start = 0) => values.every((v,i) => bytes[i+start] === v);
  if (has([37,80,68,70,45]) && new TextDecoder().decode(bytes.slice(-1024)).includes("%%EOF")) return "application/pdf";
  if (has([137,80,78,71,13,10,26,10]) && has([73,69,78,68],bytes.length-8)) return "image/png";
  if (has([255,216,255]) && has([255,217],bytes.length-2)) return "image/jpeg";
  if (has([82,73,70,70]) && has([87,69,66,80],8)) return "image/webp";
  throw Error("FILE");
}
