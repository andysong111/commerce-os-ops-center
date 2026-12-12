'use strict';
const path=require('node:path'),fs=require('node:fs');
const {review,period,collectionRecords}=require('./review.cjs');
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
async function collectionStatus(c) {
  const url='https://kt.shopling.co.kr/order/ord_gather.phtml';
  const previous=[...c.targets.values()].find(t=>t.type==='page' && t.url?.split('?')[0]===url);
  const tab=previous?.targetId||await c.open(url,true);
  let loginRequired=false;
  try {
    const getRows=()=> {
      if(document.readyState!=='complete')return null;
      if(location.pathname==='/login.phtml')return {login:true};
      if(location.origin!=='https://kt.shopling.co.kr'||location.pathname!=='/order/ord_gather.phtml')return null;
      if(!document.body.innerText.includes('주문수집시 발주처리여부'))return null;
      return [...document.querySelectorAll('tr')].filter(r=>/^\d+$/.test(r.cells[0]?.innerText.trim()) && r.cells.length>=8 && r.querySelector('input[type=checkbox]')).map(r=>({
        market:r.cells[2].innerText.trim(),account:(r.cells[3].title||r.cells[3].innerText).trim(),receipt:r.cells[5].innerText.trim()
      }));
    };
    const rows=await browserModule().wait(async()=>{const a=await c.eval(tab,'('+getRows.toString()+')()').catch(()=>null);if(a?.login){loginRequired=true;throw Error('업무센터 샵플링 로그인 후 다시 대조하세요.');}return a?.length?a:null;},20000,'전용 Chrome에서 샵플링 주문수집 화면에 로그인하세요.');
    return collectionRecords(rows);
  } finally {if(!previous && !loginRequired)await c.close(tab);}
}
function recoveryRows() {
  const previous=JSON.parse(fs.readFileSync(path.join(driverDir,'recovery-bcodes.json'),'utf8').replace(/^\uFEFF/,''));
  if(!previous.items || typeof previous.items!=='object')throw Error('기존 삭제·복구 기록 확인 필요');
  return Object.values(previous.items);
}
async function readReport(scope,replacements=[]) {
  const config=shoplingReadConfigFromEnv(process.env);
  const c=await workCenterBrowser();
  let collections;
  try {collections=await collectionStatus(c);} finally {c.disconnect();}
  const keys=[...new Set(scope.map(r=>r.key))],links=[];
  for(let i=0;i<keys.length;i+=3) links.push(...await readReceiptMarkets(config,keys.slice(i,i+3)));
  const now=Date.now(),window=period(now);
  const orders=await new ShoplingReadClient(config).readRanges('orders',splitShoplingDateRange(window.start,window.end,5),{fulfillment:true});
  const recoveries=recoveryRows();
  for(const h of replacements) {
    if(!h?.oldId||!h.newId||!h.mall||!h.account||!h.goods||!h.code)throw Error('기존·신규 판매글 연결 기록 확인 필요');
    const old=[...links,...scope].find(r=>r.id===h.oldId && r.mall===h.mall && r.account===h.account);
    const previous=recoveries.find(r=>r.target?.id===h.oldId && r.target?.mallKey===h.mall && r.target?.account===h.account);
    const base={key:h.goods,mallKey:h.mall,account:h.account};
    recoveries.push({target:{...base,id:h.oldId,mallCode:previous?.target?.mallCode||old?.code||''},
      newLink:{...base,id:h.newId,mallCode:h.code}});
  }
  return review({scope,links,orders,recoveries,collections,names:shoplingCatalogMarkets,now});
}
async function makeDriver(rec,save,session) {
  const c=await workCenterBrowser();
  try {
    const driver=await require(path.join(driverDir,'recovery-browser.cjs')).openDriver(driverDir,rec,save,session,c);
    return {...driver,disconnect:()=>c.disconnect()};
  } catch(e) {c.disconnect();throw e;}
}
module.exports={readReport,makeDriver};
