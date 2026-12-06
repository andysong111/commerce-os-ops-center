import { withdrawnReceiptGroup } from "./receiptMarketUsage.ts";
import { manualHash } from "./receiptManualFlow.ts";

export type LaunchOption = {
  barcode:string; model:string; canonical:string; name:string; next:string;
  detail:string; upload:string; registration:string; item:string;
};
export type ExceptionLead = {barcode:string; key:string; field:string};
export type WithdrawnGoods = {key:string; name:string; group:string; state:string};
export type ScanPart = {start:string; end:string; count:number; leads:ExceptionLead[]; withdrawn:WithdrawnGoods[]};
export type ExceptionHeader={draftId:string;month:string;account:string;day:string;start:string;codes:string[];options:LaunchOption[];indexed:ExceptionLead[];audit:string};
export function exceptionScanId(h:ExceptionHeader) {
  const tuples=(rows:string[][])=>rows.map(row=>JSON.stringify(row)).sort();
  return "receipt-exceptions:"+manualHash(["v1",h.draftId,h.month,h.account,h.day,h.start,h.audit,[...h.codes].sort(),
    tuples(h.options.map(o=>[o.barcode,o.model,o.canonical,o.name,o.next,o.detail,o.upload,o.registration,o.item])),
    tuples(h.indexed.map(l=>[l.barcode,l.key,l.field]))]);
}
const norm = (s:unknown)=>String(s??"").normalize("NFKC").trim().toUpperCase();
const compact = (s:unknown)=>norm(s).replace(/[\s·_-]/g,"");

export function scanReceiptExceptions(options:LaunchOption[], rows:Record<string,unknown>[], range:{start:string;end:string}):ScanPart {
  const goods=new Set<string>(), leads=new Map<string,ExceptionLead>(), retired=new Map<string,WithdrawnGoods>();
  for(const row of rows) {
    const key=String(row.goods_key??"");
    if(!/^\d+$/.test(key)) throw Error("등록일 조회 상품번호 확인 필요");
    goods.add(key);
    const group=withdrawnReceiptGroup(row.prod_group);
    if(group) retired.set(key,{key,name:String(row.prod_nm??""),group,state:String(row.sale_status??"")});
    for(const o of options) {
      const fields = [];
      if(norm(row.optPtnOptCd)===o.barcode) fields.push("옵션 B코드");
      if(/^\d+$/.test(o.canonical) && norm(row.optBarcode)===o.canonical) fields.push("숫자 바코드");
      if(o.model && norm(row.model_no)===norm(o.model)) fields.push("모델");
      if(norm(row.ptn_goods_cd).match(/^B[A-Z]{2}\d+-\d+/)?.[0]===o.barcode) fields.push("자사코드");
      if(compact(o.name).length>=4 && compact(row.prod_nm).includes(compact(o.name))) fields.push("상품명");
      for(const field of fields) leads.set(JSON.stringify([o.barcode,key,field]),{barcode:o.barcode,key,field});
    }
  }
  return {...range,count:goods.size,leads:[...leads.values()],withdrawn:[...retired.values()]};
}

export function launchExceptionStatus(records:LaunchOption[], leads:ExceptionLead[]) {
  if(leads.length) return "기존 원장 연결 확인";
  if(records.length!==1) return "출시 원장 식별 확인";
  const [o]=records;
  if(o.upload==="미시작" && o.registration==="미시작") return "신규 출시 준비";
  return "등록 이력 확인";
}
