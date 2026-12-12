'use strict';
const path=require('node:path'),fs=require('node:fs');
const {review,period}=require('./review.cjs');
const {collectionStatus}=require('./collection-event.cjs');
const {ShoplingReadClient,shoplingReadConfigFromEnv,splitShoplingDateRange}=require('./compiled/shopling/shoplingReadClient.js');
const {readReceiptMarkets}=require('./compiled/receiptUniverseMarkets.js');
const {shoplingCatalogMarkets}=require('./compiled/receiptUniverseMallCatalog.js');
const driverDir=path.join(process.env.LOCALAPPDATA,'CommerceOS','NovemberWorksheet100');
const browserModule=()=>require(path.join(driverDir,'runner.cjs'));
async function workCenterBrowser() {
  const reply=await fetch('http://127.0.0.1:43121/api/state',{signal:AbortSignal.timeout(12000)});
  if(!reply.ok)throw Error('업무센터 실행 상태를 확인하세요.');
  const {state}=await reply.json(),s=state?.shoplingSession;
  if(!s?.ready||!s.matchedTargetId||s.matchedAccount!==shoplingReadConfigFromEnv(process.env).loginId)
    throw Error('업무센터에서 주문조회 API와 같은 계정으로 샵플링에 로그인하세요.');
  const {Chrome}=require(path.join(driverDir,'chrome.cjs'));
  const c=await Chrome.connect('http://127.0.0.1:9222');
  try {
    const target=(await c.send('Target.getTargets')).targetInfos.find(t=>t.targetId===s.matchedTargetId);
    if(new URL(target?.url||'about:blank').origin!=='https://kt.shopling.co.kr')throw Error('업무센터가 확인한 샵플링 작업창에 연결하세요.');
    return c;
  } catch(e){c.disconnect();throw e;}
}
function recoveryRows() {
  const previous=JSON.parse(fs.readFileSync(path.join(driverDir,'recovery-bcodes.json'),'utf8').replace(/^\uFEFF/,''));
  if(!previous.items || typeof previous.items!=='object')throw Error('기존 삭제·복구 기록 확인 필요');
  return Object.values(previous.items);
}
async function readReport(scope,replacements=[],cutoff='') {
  const config=shoplingReadConfigFromEnv(process.env);
  const now=Date.now(),window=period(now,cutoff);
  // A close-of-day review can reuse the operator's archived B1 readings for that day.
  const receiptFile=path.join(__dirname,'account-collections.json');
  let collections;
  if(cutoff && fs.existsSync(receiptFile)) {
    const saved=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
    if(saved.login===config.loginId && saved.company===config.companyId && saved.date===cutoff &&
      Array.isArray(saved.records) && saved.records.length) collections=saved.records;
  }
  if(!collections) {
    const c=await workCenterBrowser();
    try {collections=await collectionStatus(c,browserModule().wait);} finally {c.disconnect();}
  }
  const keys=[...new Set(scope.map(r=>r.key))],links=[];
  for(let i=0;i<keys.length;i+=3) links.push(...await readReceiptMarkets(config,keys.slice(i,i+3)));
  // Orders may be imported after the purchase day. Also protect known newer orders.
  const orders=await new ShoplingReadClient(config).readRanges('orders',splitShoplingDateRange(window.start,period(now).end,5),{fulfillment:true});
  const recoveries=recoveryRows();
  for(const h of replacements) {
    if(!h?.oldId||!h.newId||!h.mall||!h.account||!h.goods||!h.code)throw Error('기존·신규 판매글 연결 기록 확인 필요');
    const old=[...links,...scope].find(r=>r.id===h.oldId && r.mall===h.mall && r.account===h.account);
    const previous=recoveries.find(r=>r.target?.id===h.oldId && r.target?.mallKey===h.mall && r.target?.account===h.account);
    const base={key:h.goods,mallKey:h.mall,account:h.account};
    recoveries.push({target:{...base,id:h.oldId,mallCode:previous?.target?.mallCode||old?.code||''},
      newLink:{...base,id:h.newId,mallCode:h.code}});
  }
  return review({scope,links,orders,recoveries,collections,names:shoplingCatalogMarkets,now,cutoff});
}
async function makeDriver(rec,save,session) {
  const adapter=require(path.join(driverDir,'recovery-browser.cjs'));
  if(typeof adapter.requireDeleteRejection!=='function' || adapter.openDriver.length<5)
    throw Error('A21 판매중지와 업무센터 연결을 지원하는 로컬 실행기로 업데이트하세요.');
  const c=await workCenterBrowser();
  try {
    const driver=await adapter.openDriver(driverDir,rec,save,session,c);
    return {...driver,disconnect:()=>c.disconnect()};
  } catch(e) {c.disconnect();throw e;}
}
module.exports={readReport,makeDriver};
