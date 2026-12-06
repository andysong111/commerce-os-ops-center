import type { SellerOptionReference } from "./receiptSellerOffers";
import { parseCsvRows } from "./csvRows.ts";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { StorefrontObservation } from "./receiptMarketObservation";
import { shoplingCatalogMarkets } from "./receiptUniverseMallCatalog.ts";

const fields=["샵플링상품코드","연동번호","마켓","계정","마켓상품코드","재조회 시각(KST)","구매페이지 확인 결과","기본가(원)","판매단위","상품 구매 가능","옵션별 추가금·구매 가능 여부"];
function observedAt(value:string) {
  const m=/^(\d{4})\. (\d{1,2})\. (\d{1,2})\. (오전|오후) (\d{1,2}):(\d\d):(\d\d)$/.exec(value);
  if(!m || +m[5]<1 || +m[5]>12) return NaN;
  const iso=m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0")+"T"+String(+m[5]%12+(m[4]==="오후"?12:0)).padStart(2,"0")+":"+m[6]+":"+m[7];
  const time=Date.parse(iso+"+09:00");
  return Number.isFinite(time) && new Date(time+9*3600000).toISOString().slice(0,19)===iso ? time : NaN;
}
export function readSellerOptionReferences(csv:string,pending:Map<string,CorrectionRow>,now=Date.now()) {
  const [header,...rows]=parseCsvRows(csv.replace(/^\uFEFF/,""));
  const keys=["샵플링 상품번호","연동번호","마켓","계정","마켓 상품번호","입고 B코드","옵션번호","마켓 조회시각","점검 당시 마켓 옵션포함 가격"];
  if(!header || keys.some(f=>header.filter(h=>h===f).length!==1)) throw Error("계정별 가격·판매중 대조 CSV의 열을 확인하세요.");
  const cols=keys.map(f=>header.indexOf(f));
  const refs:SellerOptionReference[]=[];
  for(const fields of rows) {
    const [key,id,mall,account,code,barcode,optionId,time,amount]=cols.map(i=>fields[i]??"");
    const r=pending.get(id);
    if(!r || !amount || !time) continue;
    if(r.link.key!==key || r.link.code!==code || r.link.account!==account ||
      ![r.market,r.link.mall,shoplingCatalogMarkets[r.link.mall]].includes(mall) ||
      !r.details.some(d=>d.optionId===optionId && d.barcode===barcode)) continue;
    const t=Date.parse(time);
    if(!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(time) || !Number.isFinite(t) || t>now ||
      !/^\d+$/.test(amount) || !Number.isSafeInteger(+amount) || +amount<=0) continue;
    refs.push({link:r.link,barcode,optionId,observedAt:new Date(t).toISOString(),price:+amount});
  }
  return refs;
}
export function readSellerOfferCsv(csv:string, pending:Map<string,CorrectionRow>, now=Date.now()) {
  const [header,...records]=parseCsvRows(csv.replace(/^\uFEFF/,""));
  if(!header || fields.some(f=>header.filter(h=>h===f).length!==1)) throw Error("전 마켓 구매페이지 재조회 CSV의 열을 확인하세요.");
  const cols=fields.map(f=>header.indexOf(f));
  const offers:StorefrontObservation[]=[];
  for(const record of records) {
    const [key,id,market,account,code,at,result,amount,unit,state,variants]=cols.map(i=>record[i]??"");
    const row=pending.get(id);
    if(!row) continue;
    if(row.link.key!==key || row.link.account!==account || row.link.code!==code ||
        ![row.market,row.link.mall,shoplingCatalogMarkets[row.link.mall]].includes(market)) throw Error("판매자 자료의 계정·상품번호 불일치 · "+id);
    const time=observedAt(at);
    if(result!=="구매페이지 조회됨") {
      if(Number.isFinite(time) && time<=now && result.trim()) offers.push({
        link:row.link,checkedAt:new Date(time).toISOString(),state:"unavailable",reason:result.slice(0,120)
      });
      continue;
    }
    const integer=(v:string)=>/^\d+$/.test(v) && Number.isSafeInteger(+v) && +v>0;
    if(!Number.isFinite(time) || time>now || !integer(amount) || (unit && !integer(unit)) ||
      !["가능","불가","미확인",""].includes(state)) throw Error("조회 시각·가격·판매단위를 확인하세요 · "+id);
    const names=new Set<string>();
    const options=variants ? variants.split(" | ").map(v=>{
      const m=/^(.+) \/ (-?\d+)원 \/ (가능|불가)$/.exec(v);
      if(!m || !Number.isSafeInteger(+m[2]) || +amount + +m[2]<=0 || names.has(m[1])) throw Error("판매자 자료의 옵션을 확인하세요 · "+id);
      names.add(m[1]);return {name:m[1],surcharge:+m[2],available:m[3]==="가능"};
    }):[];
    offers.push({link:row.link,state:"observed",checkedAt:new Date(time).toISOString(),base:+amount,...(unit?{pack:+unit}:{}),
      ...(["가능","불가"].includes(state)?{onSale:state==="가능"}:{}),options});
  }
  return offers;
}

