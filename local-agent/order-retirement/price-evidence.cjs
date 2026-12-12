'use strict';
const {identity,period}=require('./review.cjs');
const clean=v=>String(v??'').trim();
const listing=(mall,account,code)=>JSON.stringify([mall,account,code].map(clean));
function attachPriceEvidence(report,orders,products,links) {
  const masters=new Map(),current=new Set(links.map(identity)),counts=new Map(),byListing=new Map();
  const protectedKeys=new Set(report.rows.filter(r=>r.kind==='keep'||r.kind==='hold'||r.kind==='refresh').map(r=>r.key));
  for(const p of products){
    const key=clean(p.goods_key),states=masters.get(key)||new Set();
    states.add(clean(p.sale_status));
    masters.set(key,states);
  }
  for(const r of links){
    const key=listing(r.mall,r.account,r.code);
    counts.set(key,(counts.get(key)||0)+1);
  }
  const start=report.window.start.replaceAll('-','');
  const end=period(Date.parse(report.asOf)).end.replaceAll('-','');
  for(const o of orders){
    const date=clean(o.mall_ord_dt).replace(/\D/g,'').slice(0,8);
    if(!/^\d{8}$/.test(date)||date<start||date>end||!['배송완료','발송완료'].includes(clean(o.ord_status)))continue;
    const rate=Number(o.mall_unit_price);
    if(!Number.isSafeInteger(rate)||rate<=0)continue;
    const key=listing(o.mall_key,o.mall_login_id,o.mall_prod_key);
    const group=byListing.get(key)||[];
    group.push({goods:clean(o.prod_id),option:clean(o.opt_id),date,rate});
    byListing.set(key,group);
  }
  for(const r of report.rows){
    const group=listing(r.mall,r.account,r.code),statuses=masters.get(r.key);
    const master=statuses?.size===1?[...statuses][0]:'';
    const exact=Boolean(r.code)&&current.has(identity(r))&&counts.get(group)===1;
    const samples=exact?(byListing.get(group)||[]).filter(s=>s.goods===r.key):[];
    const rates=[...new Set(samples.map(s=>s.rate))].sort((a,b)=>a-b);
    const orderSummary=rates.length?'과거 발송 주문단가 '+rates.join(' / ')+'원 · 현재 마켓가 확인 필요':'현재 판매글에 연결된 발송 주문단가 미확인';
    r.evidence={master:master==='Z'?'샵플링 원장 삭제 · 기존 연동 보호':master?'샵플링 원장 상태 '+master:'샵플링 원장 미확인',exact,orderSummary,samples,
      sharedProtection:r.kind==='ready'&&protectedKeys.has(r.key)};
  }
  return report;
}
function retainPastObservation(report,previous) {
  if(!previous?.rows || !previous.asOf || previous.asOf>=report.asOf)return;
  const past=new Map(previous.rows.map(row=>[identity(row),row.evidence]));
  for(const row of report.rows){
    const earlier=past.get(identity(row));
    if(!row.evidence || !earlier)continue;
    if(earlier.exact){
      row.evidence.lastObservation={at:previous.asOf,orderSummary:earlier.orderSummary,master:earlier.master};
    } else if(earlier.lastObservation){
      row.evidence.lastObservation=earlier.lastObservation;
    }
  }
}
module.exports={attachPriceEvidence,retainPastObservation};
