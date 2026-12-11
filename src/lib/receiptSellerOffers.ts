import type { StorefrontLink, StorefrontObservation } from "./receiptMarketObservation";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import { manualHash } from "./receiptManualFlow.ts";

export const sameSellerLink = (a:StorefrontLink,b:StorefrontLink) =>
  a.id===b.id && a.key===b.key && a.mall===b.mall && a.code===b.code && a.account===b.account;

export type SellerOptionReference={link:StorefrontLink; barcode:string;optionId:string;observedAt:string;price:number};
export function sellerReferenceBatch(draft:string,month:string,scope:string,audit:string,refs:SellerOptionReference[]) {
  return "receipt-option-sources:"+manualHash([draft,month,scope,audit,refs.map(({link,barcode,optionId,observedAt,price})=>
    JSON.stringify([link.id,link.key,link.mall,link.account,link.code,barcode,optionId,observedAt,price])).sort()]);
}
export type CyclePriceAcceptance = {
  draftId:string; month:string; scope:string; link:StorefrontLink; barcode:string; optionId:string; catalogGroup:string;
  nextGroup:string; base:number; units:number; cost:number; checkedAt:string; decision:"KEEP_THIS_CYCLE";
};
export function appliesToNextReceipt(a:CyclePriceAcceptance,agreedAt:string,draft:string,month:string,receivedAt:number) {
  return a.draftId!==draft && a.month<=month && receivedAt>Date.parse(agreedAt);
}
export function acceptedCyclePrice(a:CyclePriceAcceptance,r:CorrectionRow,draft:string,month:string,scope:string) {
  const d=r.details[0];
  return a.decision==="KEEP_THIS_CYCLE" && a.draftId===draft && a.month===month && a.scope===scope &&
    sameSellerLink(a.link,r.link) && a.catalogGroup===r.group && r.parent==="일치" && r.options==="해당 없음" &&
    r.onSale===true && r.pack===a.units && r.base===a.base && a.base>0 && r.details.length===1 &&
    d.barcode===a.barcode && d.optionId===a.optionId && d.cost===a.cost && d.units===a.units && d.current===a.base;
}
export function sellerOfferSignature(o:StorefrontObservation) {
  const l=o.link;
  return manualHash(["seller-offer-v1",l.id,l.key,l.mall,l.account,l.code,o.state,o.base??null,o.pack??null,o.onSale??null,
    (o.options??[]).map(i=>[i.name,i.available,i.surcharge]).sort((a,b)=>String(a[0]).localeCompare(String(b[0])))]);
}
export function sellerOfferBatch(draft:string,month:string,scope:string,audit:string,offers:StorefrontObservation[]) {
  return "receipt-seller-offers:"+manualHash([draft,month,scope,audit,
    offers.map(o=>[o.link.id,o.checkedAt,sellerOfferSignature(o)]).sort((a,b)=>a[0].localeCompare(b[0]))]);
}
// File timestamps can be rounded to seconds. Two different prices in the same second need another observation.
export function inSellerAuditWindow(o:StorefrontObservation,baseline:string) {
  const at=Math.floor(Date.parse(o.checkedAt)/1000), since=Math.floor(Date.parse(baseline)/1000);
  return Number.isFinite(at) && Number.isFinite(since) && at>=since && at<=Math.floor(Date.now()/1000);
}
export function sellerOfferChoice(current:StorefrontObservation|undefined,incoming:StorefrontObservation) {
  if (!current) return incoming;
  if (!sameSellerLink(current.link,incoming.link)) return current;
  const a=Math.floor(Date.parse(current.checkedAt)/1000), b=Math.floor(Date.parse(incoming.checkedAt)/1000);
  if(b!==a) return b>a ? incoming : current;
  if(sellerOfferSignature(current)!==sellerOfferSignature(incoming))
    return {link:current.link,checkedAt:current.checkedAt,state:"unavailable" as const,reason:"동일 시각의 판매자 자료가 서로 다릅니다."};
  return current;
}
export function sellerEvidenceSummary(entries:{kind:string;r:CorrectionRow}[]) {
  const pending=entries.filter(e=>!["반영 일치","이번 차시 정상","제외","복구 연동 확인","조회 불가 인계"].includes(e.kind));
  const sources=pending.filter(e=>e.r.base!==null);
  return {pending:pending.length,matched:entries.filter(e=>e.kind==="반영 일치").length,
    accepted:entries.filter(e=>e.kind==="이번 차시 정상").length,withPrice:sources.length,
    historicalOnly:pending.filter(e=>e.r.base===null && e.r.sellerHistory?.length).length,
    withoutPrice:pending.length-sources.length,withoutPack:sources.filter(e=>!e.r.pack).length,
    ready:pending.filter(e=>e.kind==="확정 변경").length};
}

