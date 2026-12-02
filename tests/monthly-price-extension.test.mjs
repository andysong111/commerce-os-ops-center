import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import { runId, itemId, goodsKey } from './monthly-price-fixtures.mjs';
const file=(name)=>readFileSync(new URL(`../public/shopling-a21-price-option-resend/${name}`,import.meta.url),'utf8');
const token='44444444-4444-4444-8444-444444444444',fingerprint='a'.repeat(64);
function worker() {
  const storage={},log=[],listeners=[];
  let current=null,shoplingTabs=[{id:12,url:'https://a.shopling.co.kr/main.phtml'}];
  const item={id:itemId,goodsKey,state:'RESENDING',plan:{fingerprint,targets:[{mallKey:'SMALL_00069'}],optionChangeCount:1,saleStatusTransition:null},transmission:{token}};
  const context={console,URL,Error,setTimeout,clearTimeout,importScripts:()=>{},
    chrome:{storage:{local:{get:async key=>({[key]:storage[key]}),set:async value=>Object.assign(storage,value)},onChanged:{addListener:()=>{}}},runtime:{onMessage:{addListener:f=>listeners.push(f)}},tabs:{query:async()=>shoplingTabs},scripting:{}},
    loadState:async()=>current,saveState:async s=>{log.push('persist');current=s;},publicState:s=>s,
    buildBatches:rows=>[{id:'batch',goodsKeys:rows.map(r=>r.goodsKey)}],addJobs:(s,b)=>s.jobs.push(
      {id:'price',mode:'PRICE',goodsKeys:b.goodsKeys,status:'QUEUED',stage:'OPENING'},
      {id:'option',mode:'OPTION',goodsKeys:b.goodsKeys,status:'QUEUED',stage:'OPENING'}
    ),
    baselinePopupTabs:async()=>[],launchJob:async(s,j)=>{log.push(`launch:${j.mode}`);j.status='RUNNING';},finalizeOrPump:async()=>{},pump:async()=>{log.push('legacy-pump');},startRun:async()=>{log.push('legacy');},
    splitBatch:async()=>{},failJob:async()=>{},closeManaged:async()=>{},
    fetch:async url=>{log.push(url);return {ok:true,json:async()=>({ok:true,run:{id:runId},items:[item]})};},
  };
  vm.createContext(context);vm.runInContext(file('background-monthly-price.js'),context);
  const payload={month:'2026-09',runId,itemId,token,fingerprint,newClaim:true};
  const sender={frameId:0,url:'https://commerce-os-ops-center.vercel.app/china-order-manager?month=2026-09'};
  const send=(type,p=payload,s=sender)=>new Promise(resolve=>listeners[0]({type,payload:p},s,resolve));
  return {send,payload,sender,log,item,storage,context,get current(){return current;},set current(v){current=v;},get shoplingTabs(){return shoplingTabs;},set shoplingTabs(v){shoplingTabs=v;}};
}
test('extension rejects other-origin and subframe commands',async()=>{
  const w=worker();for(const sender of [{frameId:0,url:'https://evil.invalid/china-order-manager'}, {...w.sender,frameId:9}]) {
    assert.equal((await w.send('MONTHLY_PRICE_START',w.payload,sender)).error,'MONTHLY_PRICE_SENDER_REJECTED');
  }assert.equal(w.log.length,0);
});
test('dedicated login belongs to its Ops tab, reuses its window, and waits for dashboard evidence', async () => {
  const w=worker(), chrome=w.context.chrome;
  const sender={...w.sender,tab:{id:1}}, other={...w.sender,tab:{id:2}};
  let visible=false, closed=false, creates=0;
  w.context.isShoplingNavigationUrl=url=>new URL(url).origin==='https://kt.shopling.co.kr';
  chrome.storage.session=chrome.storage.local;
  chrome.tabs.query=async()=>[];
  chrome.tabs.get=async()=>{if(closed) throw Error('closed');return {id:22,windowId:7,status:'complete',url:'https://kt.shopling.co.kr/'};};
  chrome.scripting.executeScript=async({target})=>{assert.equal(target.tabId,22);assert.equal(target.allFrames,true);return [{result:visible}];};
  chrome.windows={create:async args=>{assert.equal(args.url,'https://kt.shopling.co.kr/login.phtml');creates++;return {id:7,tabs:[{id:22}]};},update:async()=>{}};
  const open=()=>w.send('MONTHLY_PRICE_LOGIN_OPEN',{},sender);
  const state=async(owner=sender)=>(await w.send('MONTHLY_PRICE_LOGIN_STATUS',{},owner)).loginState;
  await Promise.all([open(),open()]);
  await open();
  assert.equal(creates,1);assert.equal(await state(),'WAITING');
  visible=true;assert.equal(await state(),'READY');assert.equal(await state(other),'CLOSED');
  closed=true;assert.equal(await state(),'CLOSED');assert.equal(w.log.length,0);
});
test('extension one product scope uses server-verified immutable run, persists token before pump, and schedules PRICE then OPTION',async()=>{
  const w=worker(),r=await w.send('MONTHLY_PRICE_START');assert.equal(r.ok,true);assert.equal(w.current.jobs.length,2);
  assert.deepEqual(Array.from(w.current.jobs,x=>x.mode),['PRICE','OPTION']);assert.ok(w.current.jobs.every(x=>x.monthlyScope));
  assert.equal(w.current.jobs[0].goodsKeys.join(','),goodsKey);assert.ok(w.log.find(x=>x.includes('runId='+runId)));assert.ok(w.log.indexOf('persist')<w.log.findIndex(x=>x.startsWith('launch:')));assert.equal(w.log.includes('legacy'),false);
  const before=w.current.jobs.length;w.context.addJobs(w.current,{goodsKeys:[goodsKey]});assert.equal(w.current.jobs.length,before+2);assert.ok(w.current.jobs.slice(before).every(x=>x.monthlyScope));
});
test('monthly start falls back to Shopling main when no source tab is open',async()=>{
  const w=worker();w.shoplingTabs=[];const r=await w.send('MONTHLY_PRICE_START');
  assert.equal(r.ok,true);assert.equal(w.current.sourceUrl,'https://kt.shopling.co.kr/main.phtml');assert.equal(w.log.some(x=>x.startsWith('launch:')),true);
});
test('status reports success capability only when both PRICE and OPTION jobs succeeded',async()=>{
  const w=worker();await w.send('MONTHLY_PRICE_START');
  for(const job of w.current.jobs)job.status='SUCCEEDED';
  w.current.state='SUCCEEDED';
  const status=await w.send('MONTHLY_PRICE_STATUS',{token,fingerprint,goodsKey});assert.equal(status.ok,true);assert.equal(status.report.priceOnly,false);assert.equal(status.report.priceAndOption,true);
});
test('sold-out monthly transmission queues STATUS_SELLING -> PRICE -> OPTION and optional restore last',async()=>{
  const w=worker();
  w.item.plan.saleStatusTransition={before:'C',target:'B',restoreAfterTransmission:false};
  let r=await w.send('MONTHLY_PRICE_START');
  assert.equal(r.ok,true);
  assert.deepEqual(Array.from(w.current.jobs,x=>x.mode),['STATUS_SELLING','PRICE','OPTION','STATUS_SOLD_OUT']);
  assert.equal(w.current.jobs.find(x=>x.mode==='STATUS_SOLD_OUT').status,'DORMANT');
  let status=await w.send('MONTHLY_PRICE_STATUS',{token,fingerprint,goodsKey});
  assert.equal(status.report.saleStatusActivated,false);
  assert.equal(status.report.saleStatusRestored,true);
  assert.equal(status.report.saleStatusRolledBack,false);

  const w2=worker();
  w2.item.plan.saleStatusTransition={before:'C',target:'B',restoreAfterTransmission:true};
  r=await w2.send('MONTHLY_PRICE_START');
  assert.equal(r.ok,true);
  assert.deepEqual(Array.from(w2.current.jobs,x=>x.mode),['STATUS_SELLING','PRICE','OPTION','STATUS_SOLD_OUT']);
  assert.equal(w2.current.jobs.find(x=>x.mode==='STATUS_SOLD_OUT').status,'QUEUED');
});

test('monthly extension never starts OPTION before PRICE and rolls back sold-out status if PRICE fails',async()=>{
  const w=worker();
  w.item.plan.saleStatusTransition={before:'C',target:'B',restoreAfterTransmission:false};
  await w.send('MONTHLY_PRICE_START');
  assert.deepEqual(w.log.filter(x=>x.startsWith('launch:')),['launch:STATUS_SELLING']);
  const statusJob=w.current.jobs.find(x=>x.mode==='STATUS_SELLING');
  statusJob.status='SUCCEEDED';
  const price=w.current.jobs.find(x=>x.mode==='PRICE');
  const option=w.current.jobs.find(x=>x.mode==='OPTION');
  const rollback=w.current.jobs.find(x=>x.mode==='STATUS_SOLD_OUT');
  await w.context.pump();
  assert.equal(price.status,'RUNNING');assert.equal(option.status,'QUEUED');assert.equal(rollback.status,'DORMANT');
  price.status='FAILED';price.error='fixture';
  await w.context.pump();
  assert.equal(option.status,'STOPPED');
  assert.equal(rollback.status,'RUNNING');
  assert.ok(w.log.includes('launch:STATUS_SOLD_OUT'));
  rollback.status='SUCCEEDED';
  await w.context.pump();
  assert.equal(w.current.state,'PARTIAL_FAILURE');
  const report=await w.send('MONTHLY_PRICE_STATUS',{token,fingerprint,goodsKey});
  assert.equal(report.report.saleStatusRolledBack,true);
});

test('duplicate and refresh preserve token and never launch the first job twice',async()=>{
  const w=worker();await w.send('MONTHLY_PRICE_START');await w.send('MONTHLY_PRICE_START',{...w.payload,newClaim:false});assert.equal(w.log.filter(x=>x==='launch:PRICE').length,1);
});
test('missing local transmission history is not interpreted as safe-to-resend',async()=>{
  const w=worker(),r=await w.send('MONTHLY_PRICE_START',{...w.payload,newClaim:false});assert.equal(r.ok,false);assert.equal(r.error,'MONTHLY_PRICE_TRANSMISSION_HISTORY_MISSING');assert.equal(w.log.includes('pump'),false);
});
test('tampered goods key or fingerprint not accepted from Ops page',async()=>{
  const w=worker();w.item.plan.fingerprint='b'.repeat(64);const r=await w.send('MONTHLY_PRICE_START');assert.equal(r.error,'MONTHLY_PRICE_SERVER_SCOPE_NOT_VERIFIED');assert.equal(w.log.includes('pump'),false);
});
test('late server-unverified token cannot fall back to global latest proposal',async()=>{
  const w=worker();w.item.state='VERIFIED';const r=await w.send('MONTHLY_PRICE_START');assert.equal(r.error,'MONTHLY_PRICE_SERVER_SCOPE_NOT_VERIFIED');assert.equal(w.log.includes('legacy'),false);
});
test('extension update retains local journal; old listener ignores new message namespace',()=>{
  const source=file('background-v020.js');assert.match(source,/details\.reason === "install"/);assert.match(source,/startsWith\("A21_"\)/);
});
test('monthly result watcher refuses unrelated Shopling tabs and has refresh wake without resend',()=>{
  assert.match(file('background-v041.js'),/if \(job\?\.monthlyScope\) return false/);assert.match(file('background-v044.js'),/if \(job\?\.monthlyScope\) return false/);
  assert.match(file('background-v041.js'),/commerceOsWakeA21MonthlyResult/);assert.match(file('background-monthly-price.js'),/commerceOsWakeA21MonthlyResult/);
});
test('DOM parser does not guess price columns by arbitrary position',()=>{
  const source=file('monthly-price-dom.js');assert.match(source,/input_name/);assert.match(source,/header/);assert.doesNotMatch(source,/source: ["']position/);
});


function batchWorker(count=450) {
  const storage={},log=[],listeners=[];
  let current=null;
  const batchId='55555555-5555-4555-8555-555555555555';
  const makeUuid=(n)=>`aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12,'0')}`;
  const items=Array.from({length:count},(_,i)=>{
    const id=makeUuid(i+1),token=`bbbbbbbb-bbbb-4bbb-8bbb-${String(i+1).padStart(12,'0')}`,goodsKey=String(2000000+i);
    return {id,goodsKey,state:'RESENDING',plan:{fingerprint:'c'.repeat(64),targets:[{mallKey:'SMALL_00069'}],optionChangeCount:1,saleStatusTransition:null},transmission:{token,batchId}};
  });
  const context={console,URL,Error,setTimeout,clearTimeout,importScripts:()=>{},
    chrome:{storage:{local:{get:async key=>({[key]:storage[key]}),set:async value=>Object.assign(storage,value)},onChanged:{addListener:()=>{}}},runtime:{onMessage:{addListener:f=>listeners.push(f)}},tabs:{query:async()=>[]},scripting:{}},
    loadState:async()=>current,saveState:async s=>{current=s;},publicState:s=>s,
    buildBatches:rows=>{const out=[];for(let i=0;i<rows.length;i+=200)out.push({id:`batch-${i}`,index:out.length+1,goodsKeys:rows.slice(i,i+200).map(r=>String(r.goodsKey))});return out;},
    addJobs:(s,b)=>s.jobs.push({id:`p-${b.id}`,batchId:b.id,batchIndex:b.index,mode:'PRICE',goodsKeys:b.goodsKeys,status:'QUEUED',stage:'OPENING'},{id:`o-${b.id}`,batchId:b.id,batchIndex:b.index,mode:'OPTION',goodsKeys:b.goodsKeys,status:'QUEUED',stage:'OPENING'}),
    baselinePopupTabs:async()=>[],launchJob:async(_s,j)=>{log.push(`launch:${j.mode}:${j.goodsKeys.length}`);j.status='RUNNING';},finalizeOrPump:async()=>{},pump:async()=>{},startRun:async()=>{},
    splitBatch:async()=>{},failJob:async()=>{},closeManaged:async()=>{},
    fetch:async()=>({ok:true,json:async()=>({ok:true,run:{id:runId},items})}),
  };
  vm.createContext(context);vm.runInContext(file('background-monthly-price.js'),context);
  const payload={month:'2026-09',runId,batchId,newClaim:true,items:items.map(row=>({itemId:row.id,token:row.transmission.token,fingerprint:row.plan.fingerprint}))};
  const sender={frameId:0,url:'https://commerce-os-ops-center.vercel.app/china-order-manager?month=2026-09'};
  const send=(type,p=payload)=>new Promise(resolve=>listeners[0]({type,payload:p},sender,resolve));
  return {send,payload,batchId,items,log,context,get current(){return current;}};
}

test('purchase receipt sends one product at a time and a market rejection after Shopling submit never queues a retry',async()=>{
  const w = batchWorker(2);
  for (const item of w.items) {
    item.transmission.completionBasis = 'SHOPLING_SUBMIT';
    item.plan.saleStatusTransition = {target:'B',restoreAfterTransmission:true};
  }
  await w.send('MONTHLY_PRICE_BATCH_START');
  for (const [index, item] of w.items.entries()) {
    for (const [phase, mode] of ['PRICE','OPTION'].entries()) {
      const running = w.current.jobs.filter(job => job.status === 'RUNNING');
      assert.equal(running.length,1);
      const [job] = running;
      assert.deepEqual(Array.from(job.goodsKeys),[item.goodsKey]);
      assert.equal(job.mode,mode);
      job.popupTabId = 100 + index*2 + phase;
      job.popupFrameId = 0;
      job.stage = 'RESULT_WAIT';
      job.submitReceipt = { mode, goodsKey: item.goodsKey, popupTabId: job.popupTabId, frameId: 0, submitInvoked: true };
      const handled = await w.context.commerceOsMonthlyHandleDefinitiveResult(job.id, { footerConfirmed: true, resultTabId: job.popupTabId, failureCount: 1, resultRows: [item.goodsKey + ' 해당 상품이 쇼핑몰에서 검색되지 않습니다. 실패'] });
      assert.equal(handled,false);
      assert.equal(job.submitReceipt.footerConfirmed,true);
      job.status = 'SUCCEEDED'; // base completeJob after the verified footer
      await w.context.pump();
    }
  }
  const {report} = await w.send('MONTHLY_PRICE_BATCH_STATUS', { batchId: w.batchId });
  assert.equal(report.state,'SUCCEEDED');
  assert.ok(report.items.every(row => row.submitReceipts.length === 2 && !row.relistRequired));
  assert.equal(w.current.jobs.length,4);
  await w.send('MONTHLY_PRICE_BATCH_START');
  assert.equal(w.log.filter(line => line.startsWith('launch:')).length,4);
});
test('the native submit permit and acknowledgment belong to one popup and frame, including simultaneous clicks', async () => {
  const key = 'commerceOsShoplingA21PriceOptionResendV020';
  const job = { id:'purchase-price-1', goodsKeys:[goodsKey], mode:'PRICE', monthlySubmitOnly:true, status:'RUNNING',
    stage:'SEARCH_SUBMITTED', workerTabId:7, workerFrameId:1, selectedRowCount:0, popupTabId:null };
  let storage = { [key]:{ state:'RUNNING', jobs:[job] } }, listener;
  const noop = { addListener(){} };
  const context = { URL, setTimeout(){}, chrome:{ tabs:{ onUpdated:noop,query:async()=>[] }, runtime:{ onInstalled:noop, onMessage:{addListener(fn){listener=fn;}} },
    storage:{local:{get:async()=>structuredClone(storage),set:async update=>{storage=structuredClone(update);}}} } };
  vm.createContext(context);
  vm.runInContext(file('background-v020.js'),context);
  const sender={tab:{id:13},frameId:0,url:'https://kt.shopling.co.kr/prodlinkage/goods_mallMdfy_trsmt.phtml'};
  const send=(stage,source=sender,extra={})=>new Promise(resolve=>listener({type:'A21_STAGE',jobId:job.id,stage,submitMode:'PRICE',mallPriceSource:'E',payloadCount:2,joinIds:['101','102'],...extra},source,resolve));
  const list={tab:{id:7},frameId:1,url:'https://kt.shopling.co.kr/prodlinkage/goods_mallMdfy.phtml'};
  const opening=(from,code)=>send('POPUP_OPENING',from,{mallPriceSource:code,selectedRowCount:2,totalResultCount:2,selectedJoinIds:['101','102']});
  assert.equal((await opening({...list,frameId:0},'E')).ok,false);
  assert.equal((await opening(list,'P')).ok,false);
  const opened=await Promise.all([opening(list,'E'),opening(list,'E')]);
  assert.equal(opened.filter(reply=>reply.ok).length,1);
  // Real receipt journal: entry 2459 POPUP_OPENING, followed by stale search entry 2460.
  assert.equal((await send('SEARCH_SUBMITTED',list,{selectedRowCount:0})).ok,false);
  assert.equal(storage[key].jobs[0].stage,'POPUP_OPENING');
  assert.equal(storage[key].jobs[0].selectedRowCount,2);
  const claim=await new Promise(resolve=>listener({type:'A21_POPUP_CLAIM_V020'},{...sender,tab:{...sender.tab,openerTabId:7}},resolve));
  assert.equal(claim.assignment.mallPriceSource,'E');
  assert.deepEqual(Array.from(claim.assignment.selectedJoinIds),['101','102']);
  assert.equal((await send('SUBMIT_CLICKED',{...sender,frameId:1})).ok,false);
  assert.equal((await send('SUBMIT_CLICKED',{...sender,tab:{id:99}})).ok,false);
  const permits=await Promise.all([send('SUBMIT_CLICKED'),send('SUBMIT_CLICKED')]);
  assert.equal(permits.filter(row=>row.ok).length,1);
  assert.equal((await send('SUBMIT_CLICKED')).ok,false);
  assert.equal((await send('RESULT_WAIT')).ok,false);
  assert.equal((await send('RESULT_WAIT',sender,{submitInvoked:true})).ok,true);
  assert.equal(storage[key].jobs[0].submitReceipt.goodsKey,goodsKey);
  assert.equal(storage[key].jobs[0].submitReceipt.popupTabId,13);
});
test('monthly purchase result without original submit or completed footer cannot advance',async()=>{
  const w = batchWorker(1);
  w.items[0].transmission.completionBasis = 'SHOPLING_SUBMIT';
  const failures=[];
  w.context.failJob=async (id,code)=>failures.push([id,code]);
  await w.send('MONTHLY_PRICE_BATCH_START');
  const job=w.current.jobs[0];
  for (const footerConfirmed of [false,true]) {
    assert.equal(await w.context.commerceOsMonthlyHandleDefinitiveResult(job.id, { footerConfirmed, resultTabId: 23, successCount: 1 }),true);
  }
  assert.equal(failures.length,2);
  assert.equal(w.current.jobs[1].status,'QUEUED');
});
test('v0.5.15 batch mode chunks GOODSKEY by 200, opens same-phase windows in parallel, and gates OPTION until every PRICE batch succeeds',async()=>{
  const w=batchWorker(450);
  const started=await w.send('MONTHLY_PRICE_BATCH_START');
  assert.equal(started.ok,true);
  assert.equal(w.current.jobs.filter(x=>x.mode==='PRICE').length,3);
  assert.equal(w.current.jobs.filter(x=>x.mode==='OPTION').length,3);
  assert.deepEqual(Array.from(w.current.jobs.filter(x=>x.mode==='PRICE'),x=>x.goodsKeys.length),[200,200,50]);
  assert.deepEqual(w.log,['launch:PRICE:200','launch:PRICE:200','launch:PRICE:50']);
  assert.equal(w.current.jobs.some(x=>x.mode==='OPTION'&&x.status==='RUNNING'),false);
  for(const job of w.current.jobs.filter(x=>x.mode==='PRICE'))job.status='SUCCEEDED';
  await w.context.pump();
  assert.deepEqual(w.log.slice(3),['launch:OPTION:200','launch:OPTION:200','launch:OPTION:50']);
  assert.equal(w.current.jobs.filter(x=>x.mode==='OPTION'&&x.status==='RUNNING').length,3);
});

test('v0.5.15 option-phase failure activates sold-out rollback instead of terminalizing early',async()=>{
  const w=batchWorker(2);
  w.items[0].plan.saleStatusTransition={before:'C',target:'B',restoreAfterTransmission:false};
  w.payload.items=w.items.map(row=>({itemId:row.id,token:row.transmission.token,fingerprint:row.plan.fingerprint}));
  await w.send('MONTHLY_PRICE_BATCH_START');
  const selling=w.current.jobs.filter(x=>x.mode==='STATUS_SELLING');
  assert.equal(selling.length,1);
  selling.forEach(x=>x.status='SUCCEEDED');
  await w.context.pump();
  w.current.jobs.filter(x=>x.mode==='PRICE').forEach(x=>x.status='SUCCEEDED');
  await w.context.pump();
  const options=w.current.jobs.filter(x=>x.mode==='OPTION');
  assert.equal(options.length,1);
  options[0].status='FAILED';
  await w.context.finalizeOrPump();
  const rollback=w.current.jobs.find(x=>x.mode==='STATUS_SOLD_OUT'&&x.monthlyFailureRollback===true);
  assert.equal(rollback.status,'RUNNING');
  assert.ok(w.log.some(x=>x.startsWith('launch:STATUS_SOLD_OUT:')));
  let status=await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId});
  assert.equal(status.report.state,'RUNNING');
  rollback.status='SUCCEEDED';
  await w.context.finalizeOrPump();
  status=await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId});
  assert.equal(status.report.state,'PARTIAL_FAILURE');
  assert.equal(status.report.items[0].state,'PARTIAL_FAILURE');
  assert.equal(status.report.items[0].optionOutcome,'FAILED');
  assert.deepEqual(Array.from(status.report.items[0].failureCodes),['MONTHLY_A21_JOB_FAILED']);
  assert.equal(status.report.items[0].saleStatusRolledBack,true);
});

test('v0.5.17 terminal infrastructure failures never report affected items as RUNNING and expose only safe error codes',async()=>{
  const w=batchWorker(2);
  await w.send('MONTHLY_PRICE_BATCH_START');
  const price=w.current.jobs.find(x=>x.mode==='PRICE'&&x.status==='RUNNING');
  price.status='FAILED';
  price.error='V020_WORKER_FAILED';
  const option=w.current.jobs.find(x=>x.mode==='OPTION');
  option.status='STOPPED';
  option.error='secret value must not cross the bridge';
  await w.context.pump();
  const status=await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId});
  assert.equal(status.report.state,'PARTIAL_FAILURE');
  assert.ok(status.report.items.every(item=>item.state==='PARTIAL_FAILURE'));
  assert.ok(status.report.items.every(item=>item.priceOutcome==='FAILED'&&item.optionOutcome==='STOPPED'));
  assert.deepEqual(Array.from(status.report.failureCodes),['V020_WORKER_FAILED','MONTHLY_A21_JOB_FAILED']);
  assert.ok(status.report.items.every(item=>JSON.stringify(item).includes('secret value')===false));
});

test('v0.5.15 batch mode caps concurrent Shopling windows at four for a phase',async()=>{
  const w=batchWorker(1000);
  await w.send('MONTHLY_PRICE_BATCH_START');
  assert.equal(w.current.jobs.filter(x=>x.mode==='PRICE'&&x.status==='RUNNING').length,4);
  assert.equal(w.current.jobs.filter(x=>x.mode==='PRICE'&&x.status==='QUEUED').length,1);
  assert.equal(w.current.jobs.some(x=>x.mode==='OPTION'&&x.status==='RUNNING'),false);
});


test('v0.5.15 explicit result rows retry only failed GOODSKEY at stage 2',async()=>{
  const w=batchWorker(3);
  await w.send('MONTHLY_PRICE_BATCH_START');
  const price=w.current.jobs.find(x=>x.mode==='PRICE'&&x.status==='RUNNING');
  assert.ok(price);
  const keys=[...price.goodsKeys];
  const handled=await w.context.commerceOsMonthlyHandleDefinitiveResult(price.id,{
    failureCount:1,successCount:2,outcomeSummaryFound:true,
    resultRows:[keys[0]+' 성공',keys[1]+' 실패',keys[2]+' 성공'],
    evidenceSource:'fixture'
  });
  assert.equal(handled,true);
  assert.equal(price.status,'SUPERSEDED');
  assert.deepEqual(Array.from(price.monthlySucceededGoodsKeys),[keys[0],keys[2]]);
  const retry=w.current.jobs.find(x=>x.mode==='PRICE'&&x.monthlyAttempt===2);
  assert.ok(retry);
  assert.deepEqual(Array.from(retry.goodsKeys),[keys[1]]);
  assert.equal(w.current.jobs.some(x=>x.mode==='OPTION'&&x.status==='RUNNING'),false);
});

test('v0.5.15 aggregate failure without row identity narrows failed group 200 -> 20 -> individual',async()=>{
  const w=batchWorker(45);
  await w.send('MONTHLY_PRICE_BATCH_START');
  const first=w.current.jobs.find(x=>x.mode==='PRICE'&&x.status==='RUNNING');
  await w.context.commerceOsMonthlyHandleDefinitiveResult(first.id,{
    failureCount:1,successCount:44,outcomeSummaryFound:true,resultRows:[],evidenceSource:'fixture'
  });
  const stage2=w.current.jobs.filter(x=>x.mode==='PRICE'&&x.monthlyAttempt===2);
  assert.deepEqual(Array.from(stage2,x=>x.goodsKeys.length),[20,20,5]);
  const failedGroup=stage2[0];
  failedGroup.status='RUNNING';
  await w.context.commerceOsMonthlyHandleDefinitiveResult(failedGroup.id,{
    failureCount:1,successCount:19,outcomeSummaryFound:true,resultRows:[],evidenceSource:'fixture'
  });
  const stage3=w.current.jobs.filter(x=>x.mode==='PRICE'&&x.monthlyAttempt===3&&x.goodsKeys.length===1);
  assert.equal(stage3.length,20);
});

test('v0.5.15 third explicit failure becomes relist-required and never enters OPTION',async()=>{
  const w=batchWorker(1);
  await w.send('MONTHLY_PRICE_BATCH_START');
  let price=w.current.jobs.find(x=>x.mode==='PRICE'&&x.status==='RUNNING');
  for(let attempt=1;attempt<=3;attempt++){
    await w.context.commerceOsMonthlyHandleDefinitiveResult(price.id,{
      failureCount:1,successCount:0,outcomeSummaryFound:true,
      resultRows:[price.goodsKeys[0]+' 실패'],evidenceSource:'fixture'
    });
    if(attempt<3) price=w.current.jobs.find(x=>x.mode==='PRICE'&&x.monthlyAttempt===attempt+1&&x.status==='RUNNING');
  }
  assert.equal(price.status,'RELIST_REQUIRED');
  await w.context.pump();
  assert.equal(w.current.jobs.some(x=>x.mode==='OPTION'&&x.status==='RUNNING'),false);
  const report=await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId});
  assert.equal(report.report.items[0].relistRequired,true);
  assert.equal(report.report.items[0].state,'RELIST_REQUIRED');
  assert.equal(report.report.items[0].priceOutcome,'RELIST_REQUIRED');
});

test('v0.5.15 unknown completed result is held uncertain and is never auto-resent',async()=>{
  const w=batchWorker(1);
  await w.send('MONTHLY_PRICE_BATCH_START');
  const price=w.current.jobs.find(x=>x.mode==='PRICE'&&x.status==='RUNNING');
  await w.context.commerceOsMonthlyHandleDefinitiveResult(price.id,{
    failureCount:null,successCount:null,outcomeSummaryFound:false,resultRows:[],evidenceSource:'fixture'
  });
  assert.equal(price.status,'UNCERTAIN');
  assert.equal(w.current.jobs.filter(x=>x.mode==='PRICE'&&x.monthlyAttempt>1).length,0);
  const report=await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId});
  assert.equal(report.report.items[0].reviewRequired,true);
});


test('v0.5.15 sold-out goods that exhaust PRICE retries are rolled back before terminal relist report',async()=>{
  const w=batchWorker(1);
  w.items[0].plan.saleStatusTransition={before:'C',target:'B',restoreAfterTransmission:false};
  w.payload.items=w.items.map(row=>({itemId:row.id,token:row.transmission.token,fingerprint:row.plan.fingerprint}));
  await w.send('MONTHLY_PRICE_BATCH_START');
  const selling=w.current.jobs.find(x=>x.mode==='STATUS_SELLING');
  assert.equal(selling.status,'RUNNING');
  selling.status='SUCCEEDED';
  await w.context.pump();
  let price=w.current.jobs.find(x=>x.mode==='PRICE'&&x.status==='RUNNING');
  for(let attempt=1;attempt<=3;attempt++){
    await w.context.commerceOsMonthlyHandleDefinitiveResult(price.id,{
      failureCount:1,successCount:0,outcomeSummaryFound:true,
      resultRows:[price.goodsKeys[0]+' 실패'],evidenceSource:'fixture'
    });
    if(attempt<3) price=w.current.jobs.find(x=>x.mode==='PRICE'&&x.monthlyAttempt===attempt+1&&x.status==='RUNNING');
  }
  const targeted=w.current.jobs.find(x=>x.mode==='STATUS_SOLD_OUT'&&x.monthlyTargetedRollback===true);
  assert.ok(targeted);
  assert.equal(targeted.status,'RUNNING');
  targeted.status='SUCCEEDED';
  await w.context.pump();
  const report=await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId});
  assert.equal(report.report.items[0].relistRequired,true);
  assert.equal(report.report.items[0].saleStatusRolledBack,true);
});


test('v0.5.15 registered-mall readback uses a dedicated command and never reuses price-setting evidence',()=>{
  const background=file('background-monthly-price.js');
  const dom=file('monthly-price-dom.js');
  const bridge=file('monthly-price-page-bridge.js');
  assert.match(bridge,/MARKET_READ/);
  assert.match(background,/MONTHLY_PRICE_MARKET_READ/);
  assert.match(background,/main\.phtml/);
  assert.match(background,/readRegisteredMarketPrices/);
  assert.match(dom,/collectMonthlyRegisteredMarketPage/);
  assert.match(dom,/advanceMonthlyRegisteredMarketPage/);
  assert.match(dom,/REGISTERED_SHOP_TABLE/);
  assert.match(dom,/registered_shop_table/);
  assert.match(dom,/searchParams\.get\("mode"\) === "price_chg"/);
});


test('November receipt batch proves an unopened price and option pair, never a missing or submitted popup', async () => {
  const w = batchWorker(1);
  w.items[0].transmission.completionBasis = 'SHOPLING_SUBMIT';
  await w.send('MONTHLY_PRICE_BATCH_START');
  w.current.state = 'PARTIAL_FAILURE';
  const [price, option] = w.current.jobs;
  Object.assign(price, {status:'FAILED',stage:'FAILED',error:'A21_MALL_PRICE_SOURCE_NOT_FOUND'});
  Object.assign(option, {status:'STOPPED',stage:'BLOCKED_BY_PRIOR_PHASE'});
  const report = async () => (await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId})).report.items[0];
  assert.equal((await report()).stoppedBeforeSearch,true);
  price.popupTabId = 12;
  assert.equal((await report()).stoppedBeforeSearch,undefined);
  price.popupTabId = null;
  price.submitStartedAt = Date.now();
  assert.equal((await report()).stoppedBeforeSearch,undefined);
  delete price.submitStartedAt;
  w.current.jobs.pop();
  assert.equal((await report()).stoppedBeforeSearch,undefined);
});

test('price-source rejection recovers only the original closed popup before any submit', async () => {
  const w = batchWorker(1);
  w.items[0].transmission.completionBasis = 'SHOPLING_SUBMIT';
  await w.send('MONTHLY_PRICE_BATCH_START');
  w.current.state = 'PARTIAL_FAILURE';
  const [price, option] = w.current.jobs;
  Object.assign(price,{status:'FAILED',stage:'FAILED',error:'V024_PRICE_SOURCE',popupTabId:18,popupFrameId:0,selectedRowCount:5});
  Object.assign(option,{status:'STOPPED',stage:'BLOCKED_BY_PRIOR_PHASE'});
  const report = async () => (await w.send('MONTHLY_PRICE_BATCH_STATUS',{batchId:w.batchId})).report.items[0];
  w.context.chrome.tabs.query = async () => [{id:18}];
  assert.equal((await report()).closedBeforePriceSubmit,undefined);
  w.context.chrome.tabs.query = async () => { throw new Error('unavailable'); };
  assert.equal((await report()).closedBeforePriceSubmit,undefined);
  w.context.chrome.tabs.query = async () => [];
  assert.equal((await report()).closedBeforePriceSubmit,true);
  price.submitStarted = true;
  assert.equal((await report()).closedBeforePriceSubmit,undefined);
  delete price.submitStarted;
  option.submitReceipt = {submitInvoked:true};
  assert.equal((await report()).closedBeforePriceSubmit,undefined);
});

test('a delayed frame assignment cannot undo a three-row popup opening or click the search again',async()=>{
  const key='commerceOsShoplingA21PriceOptionResendV020', jobId='receipt-price-8';
  let storage={ [key]:{runId:'r',state:'RUNNING',jobs:[{id:jobId,status:'RUNNING',monthlySubmitOnly:true,
    goodsKeys:['1234567'],mode:'PRICE',workerTabId:7,workerFrameId:4,stage:'SEARCH_SUBMITTED'}]} };
  let listener, ready, release, sent=0;
  const entered=new Promise(r=>{ready=r;});
  const gate=new Promise(r=>{release=r;});
  const noop={addListener(){}};
  const ctx={URL,setTimeout(){},chrome:{runtime:{onInstalled:noop,onMessage:{addListener(f){listener=f;}}},
    tabs:{onUpdated:noop,query:async()=>[]},storage:{local:{get:async()=>structuredClone(storage),set:async v=>{storage=structuredClone(v);}}}}};
  vm.createContext(ctx); vm.runInContext(file('background-v020.js'),ctx);
  ctx.waitForListFrame=async()=>{ready(); await gate;return 4;};
  ctx.sendToFrame=async()=>{sent++;};
  const assigning=ctx.assignWorker(jobId);
  await entered;
  const reply=await new Promise(resolve=>listener({type:'A21_STAGE',jobId,stage:'POPUP_OPENING',selectedRowCount:3,
    totalResultCount:3,mallPriceSource:'E'},{tab:{id:7},frameId:4},resolve));
  assert.equal(reply.ok,true);
  release(); await assigning;
  assert.equal(sent,0);
  assert.equal(storage[key].jobs[0].stage,'POPUP_OPENING');
  assert.equal(storage[key].jobs[0].selectedRowCount,3);
});

test('original popup recovery binds the exact three selected rows once and never opens another popup',async()=>{
  for(const scenario of ['match','different','multiple','submitted']){
    const key='commerceOsShoplingA21PriceOptionResendV020';
    let storage={[key]:{runId:'monthly-r',monthlySubmitOnly:true,state:'RUNNING',jobs:[{id:'j',status:'RUNNING',mode:'PRICE',
      goodsKeys:['1234567'],workerTabId:7,workerFrameId:4,monthlySubmitOnly:true,stage:'SEARCH_SUBMITTED',updatedAt:Date.now()-15000,
      submitStarted:scenario==='submitted'}]}};
    let binds=0,opens=0;
    const tabs=Array.from({length:scenario==='multiple'?2:1},(_,index)=>({id:13+index,windowId:1,openerTabId:7,url:'https://kt.shopling.co.kr/prodlinkage/goods_mallMdfy_trsmt.phtml'}));
    const noop={addListener(){}};
    const ctx={URL,setTimeout(){},chrome:{runtime:{onInstalled:noop,onMessage:noop},tabs:{onUpdated:noop,query:async()=>tabs},
      scripting:{executeScript:async({target})=>[{result:{source:'E',ids:scenario==='different'&&target.tabId===13?['1','2','4']:['1','2','3']}}]},
      storage:{local:{get:async()=>structuredClone(storage),set:async v=>{storage=structuredClone(v);}}}}};
    vm.createContext(ctx);vm.runInContext(file('background-v020.js'),ctx);
    ctx.bindPopup=()=>{binds++;};ctx.assignWorker=()=>{opens++;};
    await Promise.all([ctx.wakeReceiptPopup(),ctx.wakeReceiptPopup()]);
    assert.equal(opens,0);
    assert.equal(binds,scenario==='match'?1:0);
    assert.equal(storage[key].jobs[0].popupTabId,scenario==='match'?13:undefined);
  }
});

test('one product with no searchable marketplace rows does not stop an independent receipt product',async()=>{
  const w=batchWorker(2);
  for(const item of w.items) item.transmission.completionBasis='SHOPLING_SUBMIT';
  await w.send('MONTHLY_PRICE_BATCH_START');
  const first=w.current.jobs.find(job=>job.status==='RUNNING');
  Object.assign(first,{status:'FAILED',stage:'FAILED',error:'A21_EMPTY_RESULT'});
  await Promise.all([w.context.pump(),w.context.pump()]);
  assert.equal(w.log.length,2);
  assert.equal(w.current.jobs.find(job=>job.goodsKeys[0]===first.goodsKeys[0]&&job.mode==='OPTION').status,'STOPPED');
  assert.equal(w.current.jobs.find(job=>job.status==='RUNNING').goodsKeys[0],w.items[1].goodsKey);
});
