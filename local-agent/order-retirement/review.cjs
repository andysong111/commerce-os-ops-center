'use strict';
const crypto = require('node:crypto');
const fields = ['id', 'key', 'mall', 'account', 'code'];
const identity = r => JSON.stringify(fields.map(k => String(r[k] ?? '').trim()));
const compact = s => String(s ?? '').trim();
const accountKey = (mall, account) => JSON.stringify([mall, account]);
const kst = ms => new Date(ms + 9 * 3600000).toISOString().slice(0,10);
function period(now, cutoff = '') {
  const today=kst(now), end=cutoff || today;
  const midnight=Date.parse(end+'T00:00:00+09:00');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(end) || !Number.isFinite(midnight) || kst(midnight)!==end || end>today)
    throw Error('주문 기준일을 확인하세요.');
  return {start:kst(midnight-59*86400000),end};
}
function sameWindow(report,window) {
  return report?.window?.start===window.start && report.window.end===window.end;
}
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function scopeRows(input) {
  if (!Array.isArray(input) || !input.length || input.length>15000) throw Error('대조한 판매글 범위를 확인하세요.');
  const ids = new Set();
  return input.map(row => {
    const r = Object.fromEntries(fields.map(k=>[k,compact(row[k])]));
    if (!/^\d+$/.test(r.id) || !/^\d+$/.test(r.key) || !/^SMALL_\d+$/.test(r.mall) ||
      !r.account || ids.has(r.id) || r.account.length>160 || r.code.length>200) throw Error('판매글·계정 식별값 확인 필요');
    ids.add(r.id);
    return r;
  });
}
function review({scope,orders,links,recoveries,collections,names,now=Date.now(),cutoff=''}) {
  const window = period(now,cutoff);
  const current = new Map(links.map(r=>[r.id,r]));
  const sellerId = r=>accountKey(r.mall,r.account);
  const marketCounts=new Map();
  for(const r of links) {
    const k=JSON.stringify([sellerId(r),r.code]);
    marketCounts.set(k,(marketCounts.get(k)||0)+1);
  }
  const start = window.start.replaceAll('-',''), end=kst(now).replaceAll('-','');
  const recent = orders.filter(o=>{
    const d=compact(o.mall_ord_dt).replace(/[-./:\s]/g,'').slice(0,8);
    return !/^20\d{6}$/.test(d) || (d>=start && d<=end);
  });
  const seller = s=>compact(s).replace(/\s/g,'');
  const rows=scopeRows(scope).map(r=>{
    const result=(kind,reason)=>({...r,kind,reason});
    const codes=new Set([r.code].filter(Boolean)), ids=new Set([r.id]), history=new Set();
    const related=recoveries.filter(h=>[h.target,h.newLink].some(v=>v?.mallKey===r.mall && v.account===r.account));
    let changed;
    do {
      changed=false;
      for(const h of related) {
        if(history.has(h))continue;
        const sides=[h.target,h.newLink].filter(v=>v?.mallKey===r.mall && v.account===r.account);
        if(!sides.some(v=>ids.has(v.id)||codes.has(v.mallCode)))continue;
        history.add(h);changed=true;
        for(const v of sides){if(v.id)ids.add(v.id);if(v.mallCode)codes.add(v.mallCode);}
      }
    } while(changed);
    const hits=recent.filter(o=>compact(o.mall_key)===r.mall && compact(o.mall_login_id)===r.account);
    if(hits.some(o=>codes.has(compact(o.mall_prod_key)))) return result('keep','같은 마켓 계정·현재 또는 이전 상품번호에 주문 있음');
    if(recent.some(o=>(!o.mall_key || !o.mall_login_id) && (!o.mall_key||o.mall_key===r.mall) && (!o.mall_login_id||o.mall_login_id===r.account) && (codes.has(compact(o.mall_prod_key)) || !o.prod_id || o.prod_id===r.key)) ||
      hits.some(o=>compact(o.prod_id)===r.key || (!o.prod_id&&!o.mall_prod_key))) return result('hold','상품번호가 달라 주문 귀속 확인 필요');
    if([...history].some(h=>h.newLink && !h.target?.mallCode))return result('hold','이전 마켓 상품번호 확인 필요');
    if(!r.code || !current.has(r.id) || identity(current.get(r.id))!==identity(r)) return result('hold','현재 마켓 상품번호·연동 확인 필요');
    if(marketCounts.get(JSON.stringify([sellerId(r),r.code]))!==1) return result('hold','같은 계정·상품번호에 여러 연동이 있음');
    for(const h of history) {
      const old=h.target,n=h.newLink,receipt=h.removeReceipt;
      if(old?.id!==r.id || old?.mallCode!==r.code || (!receipt?.ok && !n))continue;
      const replacement=current.get(n?.id);
      if(h.phase==='done' && receipt?.stage==='remove' && receipt.ok===true &&
        (receipt.outcome==='success'||receipt.absent===true) && receipt.popup && receipt.frame && receipt.result &&
        receipt.id===r.id && receipt.key===r.key && receipt.mallKey===r.mall && receipt.account===r.account && receipt.mallCode===r.code &&
        h.rotation?.receiptHash && replacement && n.id!==r.id && n.mallCode!==r.code &&
        replacement.key===r.key && replacement.mall===r.mall && replacement.account===r.account && replacement.code===n.mallCode)
        return result('retired','기존 마켓 종료 응답·새 판매글 확인 · 중복 삭제 제외');
      return result('hold','기존 삭제·교체 기록 확인 필요');
    }
    const receipts=collections.filter(c=>seller(c.market)===seller(names[r.mall]) && compact(c.account)===r.account);
    if(receipts.length!==1 || !receipts[0].ok) return result('hold','마켓 계정 주문수집 성공 기록 확인 필요');
    const collected=receipts[0].at;
    if(!Number.isFinite(collected) || collected>now || kst(collected)<window.end ||
      (!cutoff && now-collected>60*60000)) return result('refresh','기준일까지 주문수집 확인 필요');
    return result('ready','현재·이전 상품번호 대조 완료 · 기준일까지 60일 주문 0건');
  });
  return {window,asOf:new Date(now).toISOString(),rows};
}
function collectionRecords(rows) {
  return rows.map(({market,account,receipt})=>{
    const m=String(receipt).match(/^(\d{2}\.\d{2}\.\d{2})\s+(\d{2}:\d{2}:\d{2})\s*\/\s*\[([^\]]+)\]/);
    return {market,account,ok:m?.[3]==='정상',at:m?Date.parse('20'+m[1].replaceAll('.','-')+'T'+m[2]+'+09:00'):null};
  });
}
module.exports={identity,scopeRows,review,period,sameWindow,digest,collectionRecords};
