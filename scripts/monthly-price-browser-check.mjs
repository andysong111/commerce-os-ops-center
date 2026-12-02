import { cardQueueFixture, serveCardQueue } from "./fixtures/shopling-card-queue.mjs";
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
const tools=createRequire(path.join(process.env.MONTHLY_PRICE_BROWSER_TOOLS||'/tmp/monthly-price-browser','package.json'));
const {build}=tools('esbuild'),{chromium}=tools('playwright');
const root=process.cwd(), out=path.join(root,'output/monthly-price');mkdirSync(out,{recursive:true});
const contractSource=readFileSync(path.join(root,'src/lib/monthlyPriceContract.ts'),'utf8');
const fixtureExtensionVersion=contractSource.match(/MONTHLY_PRICE_EXTENSION_VERSION\s*=\s*"([^"]+)"/)?.[1];
assert.ok(fixtureExtensionVersion,'monthly price extension version is missing from the contract');
const bundle=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{MonthlyPricePanel}from'./src/components/china-order-manager/MonthlyPricePanel';const query=new URLSearchParams(location.search);createRoot(document.getElementById('root')).render(<MonthlyPricePanel month="2026-09" draftId={query.get('draftId')||undefined} ready={query.get('ready')!=='0'}/>);`,resolveDir:root,loader:'tsx'},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',alias:{'@':path.join(root,'src')}});
const runId='11111111-1111-4111-8111-111111111111',itemId='22222222-2222-4222-8222-222222222222',secondItemId='22222222-2222-4222-8222-222222222223',thirdItemId='22222222-2222-4222-8222-222222222224',token='44444444-4444-4444-8444-444444444444',fingerprint='a'.repeat(64);
let scenario='happy',events=[],started=false,extraItems=[];
let receipts = [], writeError = '';
function makeItem(){return{id:itemId,goodsKey:'1234567',state:scenario==='blocked'?'BLOCKED':scenario==='resume'?'RESENDING':'QUEUED',candidate:{productName:'테스트 상품 A',productGroup:'도매1',options:[{barcode:'ABC1-1',optionId:'1',productName:'테스트 상품 A',protectedCostKrw:500,currentCostKrw:500,unitsPerOrder:1},{barcode:'ABC1-2',optionId:'2',productName:'테스트 상품 B',protectedCostKrw:700,currentCostKrw:700,unitsPerOrder:1}],reason:scenario==='blocked'?'MONTHLY_PRICE_CONFIRMED_COST_REQUIRED':null},plan:{fingerprint,productGroup:'도매1',targets:[{mallKey:null,before:{sellPrice:1000},target:{sellPrice:1200},options:[{optionId:'1',barcode:'ABC1-1',optionValue:'화이트',beforeFinalSellPrice:1000,targetFinalSellPrice:1200,policyTargetSellPrice:1200},{optionId:'2',barcode:'ABC1-2',optionValue:'블랙',beforeFinalSellPrice:1500,targetFinalSellPrice:1800,policyTargetSellPrice:1800}]},{mallKey:'SMALL_00069'}],writes:[{},{}],protectedDecreaseCount:1,optionChangeCount:2},writeIndex:0,errorCode:scenario==='blocked'?'MONTHLY_PRICE_CONFIRMED_COST_REQUIRED':null,transmission:scenario==='resume'?{token,fingerprint}:null};}
let item=makeItem();
const snapshot=()=>({ok:true,run:started?{id:runId,month:'2026-09',policy:'MONTHLY_CONFIRMED_COST_OPTION_AWARE_INCREASE_ONLY_V2',warnings:[]}:null,items:started?[item,...extraItems]:[]});
const updateQueue = cardQueueFixture();
const server = createServer(async (req,res) => {
  if (req.url === "/api/shopling-card-queue") return serveCardQueue(req,res,updateQueue);
  if(req.url==='/bundle.js'){res.setHeader('content-type','text/javascript');return res.end(bundle.outputFiles[0].text);}
  if (req.url.startsWith('/api/china-order-manager/receipt-on-sale')) {
    if (req.method === 'POST') {
      let body=''; for await (const part of req) body+=part;
      assert.equal(JSON.parse(body).action,'refresh');
      events.push('receiptRefresh');
    } else assert.equal(req.method, 'GET');
    res.setHeader('content-type','application/json');
    return res.end(JSON.stringify({ok:true, rows:receipts}));
  }
  if(req.url.startsWith('/api/china-order-manager/monthly-price')){
    res.setHeader('content-type','application/json');
    if(req.method==='GET')return res.end(JSON.stringify(snapshot()));
    let raw='';for await(const c of req)raw+=c;const p=JSON.parse(raw);events.push(p.action);let duplicate;
    if(p.action==='start'){started=true;return res.end(JSON.stringify(snapshot()));}
    if(p.action==='resumePreflight'){
      for(const row of [item,...extraItems])if(row.state==='BLOCKED'&&['MONTHLY_PRICE_GROUP_REQUIRED','MONTHLY_PRICE_INACTIVE_LISTING','MONTHLY_PRICE_MALL_CURRENT_PRICE_REQUIRED','MONTHLY_PRICE_OPTION_BARCODE_CONFLICT'].includes(row.errorCode)){row.state='QUEUED';row.errorCode=null;}
      return res.end(JSON.stringify(snapshot()));
    }
    const target=[item,...extraItems].find(row=>row.id===p.itemId)||item;
    if (p.action === 'write' && writeError) return res.end(JSON.stringify({ok:false,code:writeError}));
    if(p.action==='reviewLegacyTransmission'){
      target.state='RESENDING';target.errorCode=null;target.transmission={token:'77777777-7777-4777-8777-777777777777',fingerprint,batchId:p.nextBatchId};
      return res.end(JSON.stringify({ok:true,item:{...target,requeued:true,marketReview:{state:'MISMATCH'}}}));
    }
    if(p.action==='prepare')target.state='PREPARED';
    if(p.action==='write'){target.writeIndex++;target.state=target.writeIndex===2?'VERIFY_PENDING':'PREPARED';}
    if(p.action==='verify')target.state='VERIFIED';
    if(p.action==='resendClaim'){duplicate=target.state==='RESENDING';target.state='RESENDING';target.transmission={token,fingerprint,...(p.batchId?{batchId:p.batchId}:{})};}
    if(p.action==='resendReport'){if(['MISSING','PARTIAL_FAILURE','STOPPED'].includes(p.report?.state)){target.state='RESENDING';target.errorCode='MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED';target.transmission={...target.transmission,result:p.report?.state==='MISSING'?'BATCH_HISTORY_MISSING':'BATCH_TERMINAL_REVIEW_REQUIRED'};}else {
      target.state='TRANSMITTED';
      if (scenario==='receiptCycle') target.transmission={...target.transmission,completionBasis:'SHOPLING_SUBMIT',result:'SHOPLING_PRICE_OPTION_SUBMITTED'};
    }}
    return res.end(JSON.stringify({ok:true,item:{...target,duplicate}}));
  }
  res.setHeader('content-type','text/html;charset=utf-8');res.end('<html><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,...(process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE?{executablePath:process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE}:{})});const page=await browser.newPage({viewport:{width:1200,height:1000}});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.addInitScript((extensionVersion)=>{
  window.bridgeEvents=[];
  window.loginState='READY';
  window.bridgeHistoryMissingItemId=null;
  window.bridgeMarketReadFailures={};
  window.bridgeTerminalRowState=null;
  window.bridgeFailureCodes=[];
  window.bridgeBatches={};
  window.addEventListener('message',e=>{
    const m=e.data;if(m?.channel!=='commerce-os-monthly-price-v1'||m.direction!=='request')return;
    window.bridgeEvents.push({command:m.command,payload:m.payload});
    if (m.command === 'LOGIN_OPEN' || m.command === 'LOGIN_STATUS') {
      window.postMessage({channel:m.channel,direction:'response',requestId:m.requestId,response:{ok:true,loginState:window.loginState}},location.origin);
      return;
    }
    if(m.command==='START'&&window.bridgeHistoryMissingItemId&&m.payload?.itemId===window.bridgeHistoryMissingItemId){
      window.postMessage({channel:m.channel,direction:'response',requestId:m.requestId,response:{ok:false,version:extensionVersion,error:'MONTHLY_PRICE_TRANSMISSION_HISTORY_MISSING'}},location.origin);
      return;
    }
    if(m.command==='MARKET_READ'&&Number(window.bridgeMarketReadFailures[m.payload?.goodsKey]||0)>0){
      window.bridgeMarketReadFailures[m.payload.goodsKey]-=1;
      window.postMessage({channel:m.channel,direction:'response',requestId:m.requestId,response:{ok:false,version:extensionVersion,error:'MONTHLY_PRICE_REGISTERED_MALL_VIEW_REQUIRED:REGISTERED_VIEW_RESULT_NOT_FOUND'}},location.origin);
      return;
    }
    if(m.command==='BATCH_START'){
      window.bridgeBatches[m.payload.batchId]=m.payload.items||[];
    }
    if(m.command==='BATCH_START'||m.command==='BATCH_STATUS'){
      const rows=window.bridgeBatches[m.payload.batchId]||[];
      const report={batchId:m.payload.batchId,state:window.bridgeTerminalRowState?'PARTIAL_FAILURE':'SUCCEEDED',phase:'DONE',activeWindows:0,itemCount:rows.length,failureCodes:window.bridgeFailureCodes,items:rows.map(row=>({itemId:row.itemId,token:row.token,fingerprint:row.fingerprint,goodsKey:row.goodsKey,state:window.bridgeTerminalRowState||'SUCCEEDED',priceOnly:false,priceAndOption:true,saleStatusActivated:true,saleStatusRestored:true,saleStatusRolledBack:false,failureCodes:window.bridgeFailureCodes}))};
      window.postMessage({channel:m.channel,direction:'response',requestId:m.requestId,response:{ok:true,version:extensionVersion,report}},location.origin);
      return;
    }
    const response={ok:true,version:extensionVersion,observation:{fakeReadOnlyFixture:true},report:{token:m.payload.token,fingerprint:m.payload.fingerprint,goodsKey:'1234567',state:'SUCCEEDED',priceOnly:false,priceAndOption:true,saleStatusActivated:true,saleStatusRestored:true}};
    window.postMessage({channel:m.channel,direction:'response',requestId:m.requestId,response},location.origin);
  });
},fixtureExtensionVersion);
try{
  await page.goto(url);
  let rule = null;
  let saves = 0;
  await page.route("**/api/china-order-manager/fixed-selling-costs", async route => {
    if (route.request().method() === "GET") return route.fulfill({json: {ok: true, rows: rule ? [rule] : []}});
    const data = route.request().postDataJSON();
    assert.equal(data.barcode, "BGG1-1");
    if (data.action === "remove") { assert.equal(data.revision, "fixture-revision"); rule = null; }
    else { assert.equal(data.unitCostKrw, 360); rule = {barcode: data.barcode, unit_cost_krw: data.unitCostKrw, product_name: "계란펀칭기", revision: "fixture-revision"}; }
    saves++;
    return route.fulfill({json: {ok: true, row: rule}});
  });
  const settings = page.locator("details").filter({has: page.getByText("B코드별 판매원가 고정", {exact:true})});
  await settings.locator("summary").click();
  await settings.getByLabel("B코드", {exact:true}).fill("BGG1-1");
  await settings.getByRole("button",{name:"고정 추가"}).click();
  assert.equal(saves, 0);
  assert.equal(await settings.getByLabel("개당 판매원가 (원)").evaluate(i => i.validity.valueMissing), true);
  await settings.getByLabel("개당 판매원가 (원)").fill("360");
  await settings.getByRole("button",{name:"고정 추가"}).click();
  await settings.getByText(/360원으로 저장했습니다/).waitFor();
  await page.reload();
  await settings.locator("summary").click();
  await settings.getByRole("button",{name:/BGG1-1.*계란펀칭기.*360원/}).click();
  await settings.getByRole("button",{name:"고정 해제",exact:true}).click();
  await settings.getByRole("button",{name:"고정 해제 확인"}).click();
  await settings.getByText(/고정을 해제했습니다/).waitFor();
  assert.equal(saves, 2);
  await page.unroute("**/api/china-order-manager/fixed-selling-costs");
  await settings.locator("summary").click();
  await page.evaluate(()=>{window.loginState='WAITING';});
  await page.getByRole('button',{name:/샵플링 전용 창 열고 예상 가격 확인/}).click();
  await page.getByRole('status').getByText(/전용 창에서 로그인/).waitFor();
  await page.waitForFunction(()=>window.bridgeEvents.some(e=>e.command==='LOGIN_STATUS'));
  assert.deepEqual(events,[]);
  await page.evaluate(()=>{window.loginState='CLOSED';});
  await page.getByRole('alert').getByText(/전용 창이 닫혔습니다/).waitFor();
  assert.deepEqual(events,[]);
  await page.evaluate(()=>{window.loginState='WAITING';});
  await page.getByRole('button',{name:/샵플링 전용 창 열고 예상 가격 확인/}).click();
  await page.waitForFunction(()=>window.bridgeEvents.filter(e=>e.command==='LOGIN_OPEN').length===2);
  await page.evaluate(()=>{window.loginState='READY';});
  await page.getByRole('button',{name:/이대로 가격조정 실행/}).waitFor();
  assert.deepEqual(events,['start','prepare']);
  assert.equal(await page.evaluate(()=>window.bridgeEvents.filter(e=>e.command==='READ').length),1);
  // A receipt run with one remaining preview and an already reviewed blocker.
  item=makeItem();
  const blocked={...makeItem(),id:secondItemId,goodsKey:'1234568',state:'BLOCKED',plan:null,errorCode:'MONTHLY_PRICE_OPTION_BARCODE_CONFLICT'};
  extraItems=[blocked];events=[];
  await page.goto(url+'?draftId=fast-purchase-draft:0123456789abcdef');
  await page.getByRole('button',{name:/예상 가격 계산 계속 \(1상품\)/}).click();
  await page.getByText(/예상 변경안 준비 완료/).waitFor();
  assert.deepEqual(events,['prepare']);
  assert.equal(blocked.state,'BLOCKED');
  assert.equal(await page.getByRole('button',{name:'예상 변경안 계산 완료'}).isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.bridgeEvents.filter(e=>e.command==='READ').map(e=>e.payload.goodsKey)),[item.goodsKey]);
  await page.getByRole('button',{name:/보류 상품 예상가 다시 확인/}).click();
  await page.getByText(/예상 변경안 준비 완료/).waitFor();
  assert.deepEqual(events,['prepare','resumePreflight','prepare']);
  assert.equal(blocked.state,'PREPARED');
  assert.equal(await page.evaluate(()=>window.bridgeEvents.some(e=>['START','BATCH_START'].includes(e.command))),false);
  // The price CTA follows the original selling-status receipts for every option.
  // A second product can proceed while the first waits for its other option.
  receipts = ['ABC1-1','ABC1-2'].map(barcode => ({barcode,jobId:barcode,quantity:1,state:'PENDING',canStart:true}));
  blocked.candidate = {...blocked.candidate, options:[blocked.candidate.options[0]]};
  events = [];
  await page.reload();
  await page.getByText('판매중 전송 접수 대기 · 가격조정 2상품').waitFor();
  const applyPrice = page.getByRole('button',{name:/이대로 가격조정 실행/});
  assert.equal(await applyPrice.count(),0);
  assert.equal(await page.getByRole('button',{name:'판매중 전송 이어가기'}).isEnabled(),true);
  assert.deepEqual(events,[]);
  receipts[0].state = 'ACCEPTED';
  receipts[0].canStart = false;
  await page.getByRole('button',{name:'결과 새로고침'}).click();
  await page.getByRole('button',{name:'이대로 가격조정 실행 (1상품)'}).click();
  await page.getByRole('status').getByText(/판매중 확인 대기 1상품 · 차시 누적 전송 종료 1상품/).waitFor();
  assert.equal(item.writeIndex,0);
  assert.equal(blocked.state,'TRANSMITTED');
  assert.equal(await applyPrice.count(),0);
  receipts[1].state = 'ACCEPTED';
  receipts[1].canStart = false;
  await page.getByRole('button',{name:'결과 새로고침'}).click();
  writeError = 'MONTHLY_PRICE_ONSALE_REQUIRED';
  events = [];
  await applyPrice.click();
  await page.getByRole('status').getByText(/판매중 확인 대기 1상품 · 차시 누적 전송 종료 1상품/).waitFor();
  assert.deepEqual(events,['write']);
  assert.equal(item.writeIndex,0);
  assert.equal(await page.getByText(/일괄전송 완료/).count(),0);
  writeError = 'MONTHLY_PRICE_SOURCE_CHANGED';
  await applyPrice.click();
  await page.getByRole('status').getByText(/가격조정 중단/).waitFor();
  assert.equal(item.writeIndex,0);
  writeError = '';
  await applyPrice.click();
  await page.getByRole('status').getByText(/차시 누적 전송 종료 2상품/).waitFor();
  assert.equal(item.state,'TRANSMITTED');
  console.log('Verified receipt-first price CTA, partial acceptance, blocked writes and accurate completion.');
  // A single operator start must retain a B-code even when a listing is missing from the pricing candidates.
  scenario='receiptCycle'; extraItems=[]; item=makeItem(); item.state='PREPARED'; events=[];
  receipts=receipts.map(row=>({...row,expectedGoodsKeys:[item.goodsKey]}));
  receipts[0].expectedGoodsKeys.push('999999');
  await page.reload();
  await page.getByRole('button',{name:'실입고 전체 판매중·가격 전송'}).click();
  await page.getByRole('status').getByText(/실입고 B코드 1\/2개 송신 완료/).waitFor();
  assert.deepEqual(events,['receiptRefresh','resumePreflight','write','write','verify','resendClaim','resendReport']);
  await page.getByText(/실입고 B코드별 진행 내역/).click();
  await page.getByText(/ABC1-1 · 가격 연결 확인 999999/).waitFor();
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('commerce:receipt-transmit:')).length),0);
  // After reopening an explicitly started run, an already-sent product has no new transmission permit.
  await page.evaluate(({runId, receipts}) => localStorage.setItem(
    'commerce:receipt-transmit:fast-purchase-draft:0123456789abcdef',
    JSON.stringify({runId,scope:JSON.stringify(receipts.map(row=>[row.barcode,row.receiptId,row.quantity]))})), {runId,receipts});
  events=[];
  await page.reload();
  await page.getByRole('status').getByText(/실입고 B코드 1\/2개 송신 완료/).waitFor();
  assert.deepEqual(events,['receiptRefresh','resumePreflight']);
  assert.equal(await page.evaluate(()=>window.bridgeEvents.filter(e=>e.command==='BATCH_START').length),0);
  scenario='happy';
  extraItems=[];
  started=false; item=makeItem(); events=[];
  await page.goto(url);await page.getByRole('button',{name:/예상 가격 확인/}).click();
  await page.getByTestId('monthly-price-preview').waitFor({state:'attached'});
  await page.getByText('ABC1-1',{exact:true}).waitFor({state:'attached'});
  await page.getByText('테스트 상품 A',{exact:true}).waitFor({state:'attached'});
  await page.getByText('ABC1-2',{exact:true}).waitFor({state:'attached'});
  await page.getByText('테스트 상품 B',{exact:true}).waitFor({state:'attached'});
  await page.getByText('1,500원',{exact:true}).waitFor({state:'attached'});
  await page.getByText('1,800원',{exact:true}).waitFor({state:'attached'});
  await page.getByText('1,000원',{exact:true}).waitFor({state:'attached'});
  await page.getByText('1,200원',{exact:true}).waitFor({state:'attached'});
  assert.deepEqual(events,['start','prepare']);
  let bridge=await page.evaluate(()=>window.bridgeEvents);assert.equal(bridge.filter(x=>x.command==='START').length,0);
  await page.getByRole('button',{name:/이대로 가격조정 실행/}).click();
  await page.getByText('전송 종료 · 마켓 확인 대기',{exact:true}).waitFor({state:'attached'});
  assert.deepEqual(events,['start','prepare','write','write','verify','resendClaim','resendReport']);
  bridge=await page.evaluate(()=>window.bridgeEvents);assert.equal(bridge.filter(x=>x.command==='START').length,0);assert.equal(bridge.filter(x=>x.command==='BATCH_START').length,1);assert.equal(bridge.find(x=>x.command==='BATCH_START').payload.runId,runId);assert.equal(bridge.find(x=>x.command==='BATCH_START').payload.newClaim,true);assert.equal(bridge.find(x=>x.command==='BATCH_START').payload.items.length,1);
  await page.getByText('상품별 결과·제외 사유').click();await page.screenshot({path:path.join(out,'preview-confirm-happy-path.png'),fullPage:true});
  assert.equal(await page.getByRole('button',{name:'예상 변경안 계산 완료'}).isDisabled(),true);
  scenario='blocked';item=makeItem();started=false;events=[];await page.goto(url);await page.getByRole('button',{name:/예상 가격 확인/}).click();await page.waitForTimeout(100);assert.deepEqual(events,['start']);assert.equal((await page.evaluate(()=>window.bridgeEvents)).filter(x=>x.command==='START').length,0);
  await page.getByText('상품별 결과·제외 사유').click();await page.screenshot({path:path.join(out,'unknown-cost-protected.png'),fullPage:true});
  scenario='resume';item=makeItem();started=true;events=[];await page.goto(url);await page.getByRole('button',{name:/미완료 가격조정 이어가기/}).click();await page.getByText('전송 종료 · 마켓 확인 대기',{exact:true}).waitFor({state:'attached'});
  assert.deepEqual(events,['resumePreflight','resendReport']);bridge=await page.evaluate(()=>window.bridgeEvents);assert.equal(bridge.find(x=>x.command==='START').payload.newClaim,false);
  scenario='resume';item=makeItem();started=true;events=[];
  const inconsistentBatchId='99999999-9999-4999-8999-999999999999';
  item.errorCode='MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED';item.transmission={token,fingerprint,batchId:inconsistentBatchId};
  await page.goto(url);await page.evaluate(({batchId,itemId,token,fingerprint})=>{window.bridgeTerminalRowState='RUNNING';window.bridgeBatches[batchId]=[{itemId,token,fingerprint,goodsKey:'1234567'}];},{batchId:inconsistentBatchId,itemId,token,fingerprint});
  await page.getByRole('button',{name:'미완료 배치 결과 복구 (1건)',exact:true}).click();
  await page.getByText('자동 처리 종료 · 배치 전체와 개별 결과가 다른 1건은 완료 처리하지 않고 실제 마켓가격 확인 대상으로 보류',{exact:true}).waitFor({state:'attached'});
  assert.equal(item.state,'RESENDING');assert.equal(item.errorCode,'MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED');
  assert.equal(item.transmission.result,'BATCH_TERMINAL_REVIEW_REQUIRED');
  assert.deepEqual(events,['resumePreflight','resendReport']);bridge=await page.evaluate(()=>window.bridgeEvents);assert.equal(bridge.filter(x=>x.command==='BATCH_STATUS').length,1);
  await page.evaluate(()=>{window.bridgeTerminalRowState=null;window.bridgeFailureCodes=[];window.bridgeBatches={};});
  scenario='resume';item=makeItem();started=true;events=[];
  const failedBatchId='99999999-9999-4999-8999-999999999998';
  item.errorCode='MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED';item.transmission={token,fingerprint,batchId:failedBatchId};
  await page.goto(url);await page.evaluate(({batchId,itemId,token,fingerprint})=>{window.bridgeTerminalRowState='PARTIAL_FAILURE';window.bridgeFailureCodes=['V020_WORKER_FAILED'];window.bridgeBatches[batchId]=[{itemId,token,fingerprint,goodsKey:'1234567'}];},{batchId:failedBatchId,itemId,token,fingerprint});
  await page.getByRole('button',{name:'미완료 배치 결과 복구 (1건)',exact:true}).click();
  await page.getByText('V020_WORKER_FAILED',{exact:true}).waitFor({state:'attached'});
  assert.equal(item.state,'RESENDING');assert.equal(item.transmission.result,'BATCH_TERMINAL_REVIEW_REQUIRED');
  await page.evaluate(()=>{window.bridgeTerminalRowState=null;window.bridgeFailureCodes=[];window.bridgeBatches={};});
  scenario='resume';item=makeItem();started=true;events=[];
  const queuedAfterMissing={...makeItem(),id:secondItemId,goodsKey:'1234568',state:'QUEUED',writeIndex:0,transmission:null,errorCode:null};
  extraItems=[queuedAfterMissing];
  await page.goto(url);await page.evaluate(id=>{window.bridgeHistoryMissingItemId=id;},itemId);
  await page.getByRole('button',{name:/미완료 가격조정 이어가기/}).click();
  await page.getByText('자동 처리 종료 · 이전 전송기록 없음 1건은 재전송하지 않고 보류 · 나머지 상품 처리 완료',{exact:true}).waitFor({state:'attached'});
  assert.equal(item.state,'RESENDING');assert.equal(item.errorCode,'MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED');
  assert.equal(queuedAfterMissing.state,'TRANSMITTED');
  assert.deepEqual(events,['resumePreflight','prepare','write','write','verify','resendClaim','resendReport','resendReport']);
  extraItems=[];
  scenario='legacyResume';item=makeItem();item.state='RESENDING';item.transmission={token,fingerprint};started=true;events=[];
  const queued={...makeItem(),id:secondItemId,goodsKey:'1234568',state:'QUEUED',writeIndex:0,transmission:null};
  const staleBlocked={...makeItem(),id:thirdItemId,goodsKey:'1234569',state:'BLOCKED',candidate:{...makeItem().candidate,productGroup:'',reason:'MONTHLY_PRICE_GROUP_REQUIRED'},plan:null,writeIndex:0,errorCode:'MONTHLY_PRICE_GROUP_REQUIRED',transmission:null};
  extraItems=[queued,staleBlocked];
  await page.goto(url);await page.getByRole('button',{name:/이전 실행 재확인·이어가기/}).click();await page.waitForTimeout(250);
  assert.equal(events[0],'resumePreflight');assert.equal(staleBlocked.errorCode,null);assert.ok(events.filter(x=>x==='prepare').length>=2);
  extraItems=[];
  scenario='happy';item=makeItem();started=true;events=[];
  item.state='BLOCKED';item.plan=null;item.writeIndex=0;item.errorCode='MONTHLY_PRICE_INACTIVE_LISTING';item.transmission=null;
  await page.goto(url);
  await page.getByRole('button',{name:/이전 실행 재확인·이어가기/}).click();
  await page.waitForTimeout(250);
  assert.equal(events[0],'resumePreflight');
  assert.equal(item.errorCode,null);
  assert.notEqual(item.state,'BLOCKED');
  assert.ok(events.includes('prepare'));
  scenario='happy';item=makeItem();started=true;events=[];
  item.state='BLOCKED';item.plan=null;item.writeIndex=0;item.errorCode='MONTHLY_PRICE_MALL_CURRENT_PRICE_REQUIRED';item.transmission=null;
  await page.goto(url);
  await page.getByRole('button',{name:/이전 실행 재확인·이어가기/}).click();
  await page.waitForTimeout(250);
  assert.equal(events[0],'resumePreflight');
  assert.equal(item.errorCode,null);
  assert.notEqual(item.state,'BLOCKED');
  assert.ok(events.includes('prepare'));
  scenario='happy';item=makeItem();started=true;events=[];
  item.state='BLOCKED';item.plan=null;item.writeIndex=0;item.errorCode='MONTHLY_PRICE_OPTION_BARCODE_CONFLICT';item.transmission=null;
  await page.goto(url);
  await page.getByRole('button',{name:/이전 실행 재확인·이어가기/}).click();
  await page.waitForTimeout(250);
  assert.equal(events[0],'resumePreflight');
  assert.equal(item.errorCode,null);
  assert.notEqual(item.state,'BLOCKED');
  assert.ok(events.includes('prepare'));
  scenario='happy';item=makeItem();started=true;events=[];
  item.state='RESENDING';item.errorCode='MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED';item.transmission={token,fingerprint};
  Object.assign(item.plan.targets[1], {before:{sellPrice:1350},target:{sellPrice:1490}});
  extraItems=[{...makeItem(),id:secondItemId,goodsKey:'1234568',state:'QUEUED',plan:null}];
  await page.goto(url);
  assert.equal(await page.getByRole('button',{name:/예상 가격 계산 계속/}).isEnabled(),true);
  await page.getByText('샵플링 쇼핑몰별 판매가',{exact:true}).click();
  const mallPriceRow=page.getByRole('row').filter({has:page.getByRole('cell',{name:'도매꾹',exact:true})});
  await mallPriceRow.getByText('1,350원').waitFor();
  await mallPriceRow.getByText('1,490원').waitFor();
  assert.equal(events.length,0);
  extraItems=[];
  await page.getByText(/^이전 전송 기록 ·/).click();
  await page.getByRole('button',{name:/이전 전송 기록 확인·이어가기 \(1건\)/}).click();
  await page.getByText(/송신 기록 확인 완료 · 송신 전 중단으로 대기 복구 0건 · 이미 정상 0건 · 실제 미반영 재전송 1건/).waitFor({state:'attached'});
  assert.deepEqual(events,['reviewLegacyTransmission','resendReport']);
  bridge=await page.evaluate(()=>window.bridgeEvents);
  assert.equal(bridge.filter(x=>x.command==='MARKET_READ').length,1);
  assert.equal(bridge.filter(x=>x.command==='BATCH_START').length,1);
  assert.equal(item.state,'TRANSMITTED');
  scenario='happy';item=makeItem();started=true;events=[];
  item.state='RESENDING';item.errorCode='MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED';item.transmission={token,fingerprint};
  const reviewAfterFailure={...makeItem(),id:secondItemId,goodsKey:'1234568',state:'RESENDING',errorCode:'MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED',transmission:{token:'88888888-8888-4888-8888-888888888888',fingerprint}};
  extraItems=[reviewAfterFailure];
  await page.goto(url);await page.evaluate(goodsKey=>{window.bridgeMarketReadFailures[goodsKey]=1;},item.goodsKey);
  await page.getByText(/^이전 전송 기록 ·/).click();
  await page.getByRole('button',{name:/이전 전송 기록 확인·이어가기 \(2건\)/}).click();
  await page.getByText(/송신 기록 확인 완료 · 송신 전 중단으로 대기 복구 0건 · 이미 정상 0건 · 실제 미반영 재전송 1건 · 확인 보류 1건 · 조회 실패 1건/).waitFor({state:'attached'});
  assert.equal(item.errorCode,'MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED');
  assert.equal(reviewAfterFailure.state,'TRANSMITTED');
  bridge=await page.evaluate(()=>window.bridgeEvents);
  assert.equal(bridge.filter(x=>x.command==='MARKET_READ').length,2);
  assert.equal(bridge.filter(x=>x.command==='BATCH_START').length,1);
  // A normal price run may handle a new item while a legacy failure stays parked.
  const newItem = {...makeItem(),id:secondItemId,goodsKey:'1234568',state:'PREPARED',transmission:null,errorCode:null};
  extraItems=[newItem];events=[];
  await page.goto(url);
  await page.getByRole('button',{name:/이대로 가격조정 실행/}).click();
  await page.waitForFunction(()=>window.bridgeEvents.some(e=>e.command==='BATCH_START'));
  bridge=await page.evaluate(()=>window.bridgeEvents);
  assert.equal(bridge.some(e=>['START','MARKET_READ'].includes(e.command)),false);
  assert.deepEqual(bridge.find(e=>e.command==='BATCH_START').payload.items.map(entry=>entry.itemId),[newItem.id]);
  await page.getByText(/가격조정 결과 · 차시 누적 전송 종료 1상품/).waitFor({state:'attached'});
  assert.equal(newItem.state,'TRANSMITTED');
  assert.equal(item.state,'RESENDING');
  extraItems=[];
  scenario='happy';item=makeItem();started=true;events=[];
  item.state='RESENDING';item.errorCode='MONTHLY_PRICE_RELIST_REQUIRED';item.transmission={token,fingerprint};
  await page.goto(url);
  assert.equal(await page.getByRole('button',{name:/미완료 가격조정 이어가기|이전 실행 재확인·이어가기/}).count(),0);
  await page.getByText(/^이전 전송 기록 ·/).click();
  await page.getByText(/마켓 전송 실패 1건 · 후속 처리 보류/).waitFor();
  scenario='happy';item=makeItem();started=false;events=[];await page.goto(url+'?ready=0');assert.equal(await page.getByRole('button',{name:/예상 가격 확인/}).isDisabled(),true);
  // Real DOM parsers in Chromium. The source price-setting page and the
  // registered-shop page are separate evidence surfaces.
  const listPage = await browser.newPage();
  const mallSelect = '<select id="price" name="tsmt_sale_price_tp"><option value="J">최종전송 판매가</option><option value="P">상품 판매가</option><option value="E">쇼핑몰별 판매가(미세팅시 최종전송판매가)</option></select>';
  const mallRadio = '<label><input type="radio" name="price" checked>최종전송판매가</label><label><input id="price" type="radio" name="price" value="J">쇼핑몰별판매가</label>';
  let capturedSource;
  for (const [control, expected] of [[mallSelect,true],[mallRadio,true],[mallSelect + mallRadio,false],[mallSelect.replace('value="E"','value="J"'),false],
    [mallSelect.replace('value="E"','value="E" hidden'),false],
    [mallSelect.replace('<option value="E"', '<optgroup disabled><option value="E"').replace('</select>', '</optgroup></select>'),false],[mallSelect.replace('value="E"','value="P"'),false],['',false]]) {
    await listPage.goto('about:blank');
    await listPage.setContent('<p>쇼핑몰상품수정 상품 수정전송</p><form><label><input id="all_srch_no_term_btn" type="checkbox">전체</label>' +
      control + '<label>검색항목<select><option>샵플링상품코드</option></select><input id="search" type="text"></label><button>검색</button></form>');
    await listPage.evaluate(() => {
      window.events = [];
      HTMLFormElement.prototype.submit = function () { window.events.push({type:'fixture_submit'}); };
      window.chrome ??= {};
      window.chrome.runtime = {onMessage:{addListener(listener){window.assign = listener;}},sendMessage:async msg => { window.events.push(msg); return {ok:true}; }};
    });
    await listPage.addScriptTag({path:path.join(root,'public/shopling-a21-price-option-resend/content-a21.js')});
    await listPage.evaluate(() => window.assign({type:'A21_LIST_ASSIGNMENT',jobId:'price-test',mode:'PRICE',goodsKeys:['114992'],stage:'OPENING'}, {}, () => {}));
    await listPage.waitForFunction(() => window.events.some(e => ['fixture_submit','A21_JOB_FAILURE'].includes(e.type)));
    const result = await listPage.evaluate(() => ({value:document.querySelector('#search').value, selected:document.querySelector('#price')?.value, checked:document.querySelector('#price')?.checked, events:window.events}));
    assert.equal(result.value, expected ? '114992' : '');
    assert.equal(result.events.filter(e => e.type === 'fixture_submit').length, expected ? 1 : 0);
    if (control === mallRadio) assert.equal(result.checked,true);
    if (control === mallSelect) {
      await listPage.evaluate(() => {
        document.body.insertAdjacentHTML('beforeend','<p>총 조회수 : 1 건</p><table><tr><td><input type="checkbox"></td><td>114992</td></tr></table><button type="button" id="modify">상품 수정전송</button>');
        document.querySelector('#modify').onclick = () => window.events.push({type:'fixture_popup'});
        window.assign({type:'A21_LIST_ASSIGNMENT',jobId:'price-test',mode:'PRICE',goodsKeys:['114992'],stage:'SEARCH_SUBMITTED'}, {}, () => {});
      });
      await listPage.waitForFunction(() => window.events.some(e => e.type === 'fixture_popup'));
      capturedSource = await listPage.evaluate(() => window.events.find(e => e.stage === 'POPUP_OPENING')?.mallPriceSource);
      assert.equal(capturedSource,'E');
    }
    if (expected) assert.equal(result.selected,control === mallRadio ? 'J' : 'E');
    else assert.ok(result.events.some(e => e.code === 'A21_MALL_PRICE_SOURCE_NOT_FOUND'));
  }
  const workerSource = readFileSync(path.join(root,'public/shopling-a21-price-option-resend/background-v020.js'),'utf8');
  await listPage.goto('about:blank');
  await listPage.addScriptTag({content:workerSource.slice(workerSource.indexOf('function originalListSelection('),workerSource.indexOf('const wakingRuns'))});
  for (const [control, allowed] of [[mallSelect,true],[mallSelect.replace('value="E"','value="J"'),false],[mallSelect + mallSelect,false],
    [mallSelect.replace('value="E"','value="E" hidden'),false]]) {
    const proof = await listPage.evaluate(markup => {
      document.body.innerHTML = markup + '<table><tr><td><input type="checkbox" name="row" value="101" checked>114992</td></tr></table>';
      const select = document.querySelector('select');
      select.selectedIndex = [...select.options].findIndex(option => option.textContent.startsWith('쇼핑몰별'));
      window.name = 'commerce-os-a21-v016:' + encodeURIComponent(JSON.stringify({jobId:'same',runId:'run',mode:'PRICE'}));
      return window.originalListSelection('same','run','PRICE','114992');
    }, control);
    assert.deepEqual(proof, allowed ? {source:'E',ids:['101']} : null);
  }
  await listPage.close();
  console.log('Verified A21 dropdown and radio search, plus ambiguous and missing price controls.');

  // The native function is a local recorder. The fixture serves the complete popup without contacting Shopling.
  const extensionRoot = path.join(root,'public/shopling-a21-price-option-resend');
  const manifest = JSON.parse(readFileSync(path.join(extensionRoot,'manifest.json'),'utf8'));
  const mainScript = manifest.content_scripts.find(entry => entry.world === 'MAIN').js[0];
  const radio = (name,value,label) => `<label><input type="radio" name="${name}" value="${value}">${label}</label>`;
  const general = ['item_nm','price','ctg','img','fee','desc','keyword','paysvc','dlvyinfo'];
  for (const [mode,expected,hidden,swapAtPermit,success] of [
    ['PRICE',capturedSource,['E'],false,true], ['PRICE','J',['J'],false,true],
    ['PRICE',capturedSource,['J'],false,false], ['PRICE',undefined,['E'],false,false],
    ['PRICE',capturedSource,['E','P'],false,false], ['PRICE',capturedSource,[],false,false],
    ['PRICE',capturedSource,['E'],true,false], ['OPTION',undefined,[],false,true],
  ]) {
    const popup = await browser.newPage();
    const fixture = radio('modify_tp','goods_normal','일반내용수정') + radio('modify_tp','goods_stock','옵션송신') +
      radio('trsmt_env_mody_opt','1','옵션송신') + general.map(field => radio('trsmt_env_mody_'+field,'Y','수정') + radio('trsmt_env_mody_'+field,'','수정안함')).join('') +
      hidden.map(value => `<input type="hidden" name="tsmt_sale_price_tp" value="${value}">`).join('') +
      '<input type="hidden" name="prod_join_chk[]" value="101">';
    await popup.route('**/*',route => route.fulfill({contentType:'text/html',body:fixture}));
    await popup.goto('http://fixture.invalid/prodlinkage/goods_mallMdfy_trsmt.phtml');
    await popup.evaluate(({mode,expected,swapAtPermit}) => {
      window.events = [];
      window.goods_mallMdfy_submit_sp = () => window.events.push({type:'native',price:document.querySelector('input[name="trsmt_env_mody_price"]:checked')?.value, option:document.querySelector('input[name="trsmt_env_mody_opt"]:checked')?.value});
      window.chrome ??= {};
      let claimed = false;
      window.chrome.runtime = {onMessage:{addListener(){}},sendMessage:async msg => {
        window.events.push(msg);
        if (msg.type === 'A21_POPUP_CLAIM_V020') {
          if (claimed) return {ok:false};
          claimed = true;
          return {ok:true,assignment:{jobId:'price-test',mode,mallPriceSource:expected}};
        }
        if (msg.stage === 'SUBMIT_CLICKED' && swapAtPermit) document.querySelector('[name="tsmt_sale_price_tp"]').value = 'J';
        return {ok:true};
      }};
    },{mode,expected,swapAtPermit});
    await popup.addScriptTag({path:path.join(extensionRoot,mainScript)});
    await popup.addScriptTag({path:path.join(extensionRoot,'content-a21-v0522.js')});
    await popup.waitForFunction(() => window.events.some(e => e.stage === 'RESULT_WAIT' || e.type === 'A21_JOB_FAILURE'));
    const events = await popup.evaluate(() => window.events);
    assert.equal(events.filter(e => e.type === 'native').length,success ? 1 : 0);
    if (success) {
      assert.equal(events.find(e => e.type === 'native')[mode === 'OPTION' ? 'option' : 'price'],mode === 'OPTION' ? '1' : 'Y');
      assert.ok(events.some(e => e.stage === 'RESULT_WAIT' && e.submitInvoked));
    } else assert.ok(events.some(e => e.code === (swapAtPermit ? 'V024_MAIN_SUBMIT_FAILED' : 'V024_PRICE_SOURCE')));
    await popup.close();
  }
  console.log('A21 list-to-popup selling price source and native submit guard verified.');
  const shop=await browser.newPage();
  await shop.route(/^https:\/\/(?:a|kt)\.shopling\.co\.kr\//,route=>{
    const requestUrl=new URL(route.request().url());
    let body='';
    if(requestUrl.pathname==='/prod/prodShopInfo.phtml'&&requestUrl.searchParams.get('mode')==='price_chg'){
      body='<table><tr><th>쇼핑몰</th><th>소비자가</th><th>판매가</th><th>매입가</th></tr><tr><td>도매꾹</td><td>7,777</td><td>1,234</td><td>222</td></tr></table>';
    }else if(requestUrl.pathname==='/prod/prodShopInfo.phtml'&&requestUrl.searchParams.get('mode')==='modify'){
      body='<button>등록된 쇼핑몰 보기</button><table><tr><th>상태</th><th>쇼핑몰명</th><th>몰상품코드</th><th>몰상품명</th><th>몰판매가</th></tr><tr><td>삭제</td><td>도매꾹</td><td>OLD-1</td><td>fixture old</td><td>18,700</td></tr><tr><td>판매중</td><td>도매꾹</td><td>LIVE-1</td><td>fixture live</td><td>12,900</td></tr></table>';
    }else if(requestUrl.pathname==='/main.phtml'){
      body='<div>[A21] 쇼핑몰상품수정</div><a id="a4-menu" href="/prod/prodLst.phtml">[A4] 상품조회수정</a>';
    }else{
      body=`<div>총 조회수 : <span id="result-count">0건</span></div>
      <table>
        <tr><td>화면출력</td><td><select id="sort-select"><option>샵플링상품코드</option><option>상품명</option></select><select><option>내림차순</option></select></td></tr>
        <tr><td>보이여부</td><td><label><input id="image-view" type="checkbox">상품이미지보기</label> <label><input id="registered-view" type="checkbox">상품이 등록된 쇼핑몰 보기</label></td></tr>
        <tr id="goods-search-row"><td>검색항목</td><td><select id="goods-search-select"><option value="">검색항목</option><option value="goods">샵플링상품코드</option><option value="own">자사상품코드</option></select><input id="goods-search-input" type="text" value="" placeholder="샵플링상품코드, 자사상품코드, 쇼핑몰상품코드 (콤마로 구분하여 입력하면 다중검색이 됩니다)"><input id="fixture-search" type="button" value="검색"></td></tr>
      </table>
      <table id="product-results"><tr><th>NO</th><th>샵플링상품코드</th><th>상품명</th><th>상품관리</th><th>쇼핑몰</th></tr></table>
      <script>
      (()=>{let phase=0;document.getElementById('fixture-search').addEventListener('click',()=>{
        const select=document.getElementById('goods-search-select');
        const input=document.getElementById('goods-search-input');
        if(select.value!=='goods'||input.value!=='1234567')return;
        if(phase===0){
          phase=1;document.getElementById('result-count').textContent='1건';
          document.getElementById('product-results').insertAdjacentHTML('beforeend','<tr id="goods-row"><td>1</td><td>1234567</td><td>fixture</td><td>수정</td><td>도매꾹</td></tr>');
          return;
        }
        if(!document.getElementById('registered-view').checked)return;
        if(document.getElementById('registered-inline'))return;
        const table=document.createElement('table');table.id='registered-inline';
        table.innerHTML='<tr><th>상태</th><th>사이트</th><th>ID</th><th>몰상품코드</th><th>몰상품명</th><th>몰판매가</th></tr><tr><td>삭제</td><td>도매꾹</td><td>andy801</td><td>OLD-2</td><td>old</td><td>18,700</td></tr><tr><td>판매중</td><td>도매꾹</td><td>andy801</td><td>LIVE-2</td><td>live</td><td>12,900</td></tr>';
        document.body.appendChild(table);
      });})();
      </script>`;
    }
    return route.fulfill({contentType:'text/html; charset=utf-8',body});
  });
  await shop.goto('https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id=1234567');
  await shop.addScriptTag({content:readFileSync('public/shopling-a21-price-option-resend/monthly-price-dom.js','utf8')});
  const observed=await shop.evaluate(()=>collectMonthlyPricePage('1234567'));
  assert.ok(observed,JSON.stringify(await shop.evaluate(()=>({charset:document.characterSet,text:document.body.innerText}))));
  assert.equal(observed.rows[0].sellPrice,1234);assert.equal(observed.rows[0].consumerPrice,7777);assert.equal(observed.rows[0].purchasePrice,222);
  assert.equal('marketRows' in observed,false);
  await shop.goto('https://kt.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id=1234567');
  await shop.addScriptTag({content:readFileSync('public/shopling-a21-price-option-resend/monthly-price-dom.js','utf8')});
  assert.equal((await shop.evaluate(()=>collectMonthlyPricePage('1234567'))).rows[0].sellPrice,1234);
  assert.equal(await shop.evaluate(()=>collectMonthlyPricePage('1234568')),null);
  await shop.goto('https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id=1234567');

  await shop.evaluate(()=>sessionStorage.setItem('commerceOsMonthlyRegisteredMallGoodsKey','1234567'));
  await shop.goto('https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=modify&prod_id=1234567');
  await shop.addScriptTag({content:readFileSync('public/shopling-a21-price-option-resend/monthly-price-dom.js','utf8')});
  const registered=await shop.evaluate(()=>collectMonthlyRegisteredMarketPage('1234567'));
  assert.ok(registered);
  assert.equal(registered.marketEvidence,'REGISTERED_SHOP_TABLE');
  assert.equal(registered.marketRows.length,2);
  assert.equal(registered.marketRows.find(x=>x.status==='판매중').sellPrice,12900);
  assert.equal(registered.marketRows.find(x=>x.status==='판매중').mallProductCode,'LIVE-1');
  assert.equal(registered.marketRows[0].source,'registered_shop_table');

  await shop.goto('https://a.shopling.co.kr/main.phtml');
  await shop.addScriptTag({content:readFileSync('public/shopling-a21-price-option-resend/monthly-price-dom.js','utf8')});
  const shellProbe=await shop.evaluate(()=>inspectMonthlyRegisteredMarketFrame('1234567'));
  assert.equal(shellProbe.state,'A4_MENU_AVAILABLE');
  const shellNav=await shop.evaluate(()=>advanceMonthlyRegisteredMarketPage('1234567'));
  assert.equal(shellNav.state,'A4_MENU_OPENED');
  await shop.waitForURL(/\/prod\/prodLst\.phtml/);
  await shop.addScriptTag({content:readFileSync('public/shopling-a21-price-option-resend/monthly-price-dom.js','utf8')});
  const frameProbe=await shop.evaluate(()=>inspectMonthlyRegisteredMarketFrame('1234567'));
  assert.equal(frameProbe.state,'A4_READY');

  const firstSearch=await shop.evaluate(()=>advanceMonthlyRegisteredMarketPage('1234567'));
  assert.equal(firstSearch.state,'SEARCH_SUBMITTED');
  assert.equal(await shop.locator('#goods-search-select').inputValue(),'goods');
  assert.equal(await shop.locator('#goods-search-input').inputValue(),'1234567');
  assert.equal(await shop.locator('#image-view').isChecked(),false);
  assert.equal(await shop.locator('#registered-view').isChecked(),false);
  assert.equal(await shop.locator('#goods-row').count(),1);

  const afterSearchProbe=await shop.evaluate(()=>inspectMonthlyRegisteredMarketFrame('1234567'));
  assert.ok(['A4_READY','A4_WITH_GOODS'].includes(afterSearchProbe.state));
  const navState=await shop.evaluate(()=>advanceMonthlyRegisteredMarketPage('1234567'));
  assert.equal(navState.state,'REGISTERED_VIEW_SEARCH_SUBMITTED');
  assert.equal(navState.fieldLabel,'샵플링상품코드');
  assert.equal(await shop.locator('#goods-search-select').inputValue(),'goods');
  assert.equal(await shop.locator('#goods-search-input').inputValue(),'1234567');
  assert.equal(await shop.locator('#image-view').isChecked(),false);
  assert.equal(await shop.locator('#registered-view').isChecked(),true);
  const inlineRegistered=await shop.evaluate(()=>collectMonthlyRegisteredMarketPage('1234567'));
  assert.ok(inlineRegistered);
  assert.equal(inlineRegistered.marketRows.find(x=>x.status==='판매중').sellPrice,12900);
  assert.equal(inlineRegistered.marketRows.find(x=>x.status==='판매중').mallProductCode,'LIVE-2');

  await shop.goto('https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id=1234567');
  await shop.addScriptTag({content:readFileSync('public/shopling-a21-price-option-resend/monthly-price-dom.js','utf8')});
  assert.equal(await shop.evaluate(()=>collectMonthlyRegisteredMarketPage('1234567')),null);
  assert.deepEqual(errors,[]);writeFileSync(path.join(out,'browser-result.json'),JSON.stringify({ok:true,scenarios:['preview-before-write','batched-market-send','explicit-confirm','unknown-cost-blocked','refresh-resume','terminal-batch-running-row-held-for-review','history-missing-does-not-block-remaining-items','legacy-group-block-resume','inactive-only-resume','zero-mall-block-resume','option-barcode-conflict-resume','legacy-market-review-resends-only-mismatch','legacy-market-review-continues-after-read-failure','relist-terminal-hides-resume','receipt-prerequisite','DOM-header-mapping','registered-shop-table-readonly','registered-shop-a4-menu-navigation','registered-shop-action-frame-probe','registered-shop-checkbox-second-search','registered-shop-exact-search-row-and-checkbox','ambiguous-DOM-blocked'],productionWrites:false},null,2));
}finally{await browser.close();await new Promise(r=>server.close(r));}
