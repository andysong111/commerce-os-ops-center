import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './monthly-price-module.mjs';
import { readFileSync } from 'node:fs';
const followup = loadModule('../src/lib/internalChinaReceiptFollowupCore.ts', {});
const core = loadModule('../src/lib/receiptOnSaleCore.ts', { './internalChinaReceiptFollowupCore': followup });
const draftId = 'fast-purchase-draft:0123456789abcdef0123';
const id = '33333333-3333-4333-8333-333333333333';
const barcode = 'BBA1-1', jobId = 'receipt-onsale:' + id + ':' + barcode;
const row = { barcode, productKind:'OPTION', desiredStatus:'ON_SALE', exactInventoryQuantity:5, syncNeeded:false, salesCoverageReady:true, goodsKeys:['10001'] };
const report = { state:'READY', rows:[row] };
function receipt(id, code, qty, date='2026-11-21') {
  return { input_snapshot:{barcode:code, sourceSystem:'fast-purchase-mvp', sourceRunId:draftId, status:'RECEIVED', occurredAt:date, payload:{receiptId:id,draftId}},
    result_snapshot:{barcode:code, accepted:true, receiptId:id, receivedNow:qty, draftId, cycleMonth:'2026-11', followupVersion:1, receiptLineCount:1} };
}
function evidence(job=jobId) {
  return { stockPlanComplete:true, stockStateGroupReceipts:['OPTION_SEND','PRODUCT_SALE_STATUS_SEND'].map((kind,i) => ({
    transmissionKind:kind, goodsKeys:['10001'], acceptedPopupTabId:5+i,
    evidence:{originalSubmitReceipt:{receiptKey:job+':execution:'+(i?'SINGLE':'OPTION')+':10001', assignmentOwnerKey:job+':execution:'+(i?'SINGLE':'OPTION')+':10001', productKind:i?'SINGLE':'OPTION',popupFrameId:0,topChecked:true,targetChecked:true,desiredStatus:'ON_SALE', goodsKeyQuery:'10001',popupTabId:5+i,
      submitDispatchMethod:'ORIGINAL_SHOPLING_FUNCTION',shoplingSubmitInvoked:true,submitConfirmSeen:true,submitControlVerified:true}}
  })) };
}
test('archived option worker is recoverable only for its signed group and original native popup; it remains held', () => {
  const keys = ['71','72','73','74','75','76','77'];
  const original = jobId + '/a21/0/0';
  const binding = original + ':' + original + ':OPTION:' + keys.join(',');
  const proof = { ...evidence().stockStateGroupReceipts[0].evidence.originalSubmitReceipt,
    goodsKeyQuery: keys.join(','), receiptKey: binding, assignmentOwnerKey: binding, popupTabId: 301, popupFrameId: 4, invokedAt: 1001 };
  const start = {jobId, barcode, outcome:'STARTED', desiredStatus:'ON_SALE',
    evidence:{expected:keys.flatMap(key=>['OPTION_SEND:'+key,'PRODUCT_SALE_STATUS_SEND:'+key])}};
  const end = {jobId, barcode, eventId:jobId+':UNCERTAIN',outcome:'UNCERTAIN',desiredStatus:'ON_SALE',
    evidence:{code:'SHOPLING_HF102_PARTIAL_OR_UNCERTAIN',failureCode:'HF86_TRUSTED_CLICK_POPUP_TIMEOUT',
      stockPlanComplete:false,browserMutationStarted:true,retrySafe:false,coalescedTransmission:false,
      continueRemainingBcodesAfterFailure:true,coalescedJobIds:[jobId],stoppedGroup:0,goodsKeyIndex:0,
      sharedA21OwnerJobId:original,history:[{lastMileReceipt:proof}]}};
  assert.deepEqual({...core.archivedReceiptPopup(start,end)},{tabId:301,frameId:4,invokedAt:1001});
  assert.equal(core.receiptOnSaleProof(end.evidence,start.evidence.expected, jobId),false);
  for (const patch of [{goodsKeyIndex:1}, {failureCode:'UNKNOWN'}, {coalescedJobIds:[jobId,'another']}, {history:[]},
    {history:[{lastMileReceipt:{...proof,submitConfirmSeen:false}}]}, {history:[{lastMileReceipt:{...proof,popupFrameId:-1}}]},
    {history:[{lastMileReceipt:{...proof,goodsKeyQuery:'74,77'}}]}, {history:[{lastMileReceipt:proof},{lastMileReceipt:{...proof,popupTabId:302}}]}]) {
    assert.equal(core.archivedReceiptPopup(start,{...end,evidence:{...end.evidence,...patch}}),null);
  }
  assert.equal(core.archivedReceiptPopup(start,{...end,barcode:'other'}),null);
});

test('BCD8-1 keeps the product held while its 34 completed option rows identify the original popup for queue recovery', () => {
  const { start, terminal } = JSON.parse(readFileSync(new URL('./fixtures/receipt-onsale-bcd8-1-popup.json', import.meta.url)));
  const { evidence: e } = terminal, leg = e.completedStockPlanLegs[0];
  const proof = leg.evidence.originalSubmitReceipt;
  assert.deepEqual({ ...core.archivedReceiptPopup(start, terminal) },
    { tabId: proof.popupTabId, frameId: proof.popupFrameId, invokedAt: proof.invokedAt });
  const target = { jobId: start.jobId, barcode: start.barcode, receiptId: id, quantity: 1, receivedAt: 0, verifiedPhysical: true };
  const status = core.receiptOnSaleState(target, report, [start, terminal]);
  assert.equal(status.state, 'HELD');
  assert.equal(status.canStart, false);
  assert.match(status.message, /옵션 전송 접수 완료/);
  assert.equal(core.receiptOnSaleProof(e, start.evidence.expected, start.jobId), false);
  for (const mutate of [
    x => { x.priorA21TransmissionSubmitted = null; },
    x => { x.stage = 'WAIT_A21_RESULT'; },
    x => { x.failureCode = 'A21_POPUP_CLAIM_TIMEOUT_EXTERNAL_STATE_PRESENT_HF53'; },
    x => { x.remainingTransmissionGroups[0].goodsKeys.pop(); },
    x => { x.completedStockPlanLegs[0].goodsKeys.reverse(); },
    x => { x.completedStockPlanLegs[0].evidence.originalSubmitReceipt.assignmentOwnerKey += ':other'; },
    x => { x.completedStockPlanLegs[0].evidence.failureCount = 0; },
    x => { x.completedStockPlanLegs[0].evidence.processingOverlayPresent = true; },
    x => { x.history = []; },
    x => { x.history.push({lastMileReceipt: proof}); },
    x => { x.retryAllowedAutomatically = false; },
    x => { x.newResultTabIds = [12345]; },
    x => { x.originalSubmitReceipt = proof; },
  ]) {
    const other = structuredClone(terminal);
    mutate(other.evidence);
    assert.equal(core.archivedReceiptPopup(start, other), null);
  }
});

test('an aged receipt releases only its armed owner after every planned native submit is verified', async () => {
  const expected = ['OPTION_SEND:10001','PRODUCT_SALE_STATUS_SEND:10001'];
  const start = {jobId,barcode,outcome:'STARTED',desiredStatus:'ON_SALE', evidence:{expected}};
  const terminal = {jobId,barcode,eventId:jobId+':SUCCEEDED',outcome:'SUCCEEDED',evidence:evidence()};
  for (const leg of terminal.evidence.stockStateGroupReceipts) leg.evidence.originalSubmitReceipt.invokedAt = 1001;
  const ticket = {kind:'receipt', key:jobId,id:'test-ticket',secret:'owner'};
  let armed = true;
  const db = {from() {
    const filters={};
    return {select(){return this;}, eq(k,v){filters[k]=v;return this;},
      async in(k,ids){assert.ok(ids.includes(jobId+':SUCCEEDED'));assert.equal(filters.source,'COMMERCE_OS_INVENTORY_STOCK_CONTROL');
        return {data:[{correlation_id:draftId,input_snapshot:terminal}]};},
      async maybeSingle(){
        if (filters.source_event_id) return {data:{result_snapshot:{active:{...ticket,armed}}}};
        assert.equal(filters['input_snapshot->>eventId'],jobId+':start');
        assert.equal(filters.correlation_id,draftId);return {data:{input_snapshot:start}};
      }};
  }};
  const store=loadModule('../src/lib/shoplingCardQueueStore.ts',{
    './supabase/admin.ts':{createSupabaseAdminClient:async()=>db},'./shoplingCardQueue.ts':{},
    './receiptOnSaleCore':core,'./internalChinaReceiptFollowupCore':followup,'./inventoryStockControl':{SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE:'stock'}
  });
  assert.deepEqual({...await store.inspectReceiptTurn(ticket)},{jobId,barcode,completed:true,invokedAt:1001});
  assert.equal(await store.inspectReceiptTurn({...ticket,secret:'other'}),null);
  armed=false;assert.equal(await store.inspectReceiptTurn(ticket),null);armed=true;
  terminal.evidence.stockStateGroupReceipts.pop();assert.equal(await store.inspectReceiptTurn(ticket),null);
});

function physicalReceipt() {
  const event = receipt(id, barcode, 4);
  const hash = 'a'.repeat(64);
  Object.assign(event.input_snapshot.payload, { confirmedPhysicalHash: 'sha256:'+'b'.repeat(64), pricingVoucherHash: hash });
  event.result_snapshot.pricingVoucherHash = hash;
  return event;
}
test('November receipt can change status without a stock count and respects later stockouts and active dispatch', () => {
  const [target] = core.receiptOnSaleTargets(draftId,[physicalReceipt()]);
  const state = (rows, estimate) => core.receiptOnSaleState(target, {state:'READY',rows}, [], estimate);
  assert.equal(state([]).stockBasis, 'PHYSICAL_RECEIPT');
  assert.equal(state([], {stockBand:'OUT', occurredAt:'2026-11-20'}).canStart, true);
  assert.equal(state([], {stockBand:'OUT', occurredAt:'2026-11-22'}).canStart, false);
  assert.equal(state([], {stockBand:'LOW', occurredAt:'2026-11-22'}).stockBasis,'PHYSICAL_RECEIPT');
  assert.equal(state([{...row,desiredStatus:'SOLD_OUT',salesCoverageReady:false,resetAt:'2026-11-22'}]).canStart,false);
  assert.equal(state([{...row,desiredStatus:'SOLD_OUT',exactInventoryQuantity:0}]).canStart,false);
  const stale = {...row,latestSyncOutcome:'UNCERTAIN',syncBlocked:false,latestSyncAt:'2026-11-18'};
  assert.equal(state([stale]).stockBasis,'EXACT');
  for (const patch of [{latestSyncAt:'2026-11-22'}, {syncBlocked:true}, {latestSyncOutcome:'STARTED'}])
    assert.equal(state([{...stale,...patch}]).canStart,false);
  assert.equal(core.receiptOnSaleState(target,undefined,[]).canStart,false);
  const olderStart={jobId:'prior-receipt',barcode,outcome:'STARTED',occurredAt:'2026-11-15'};
  const olderFailure={...olderStart,outcome:'FAILED',occurredAt:'2026-11-18',evidence:{marketFailureCount:1}};
  assert.equal(core.receiptOnSaleState(target,report,[olderStart,olderFailure]).canStart,true);
  assert.equal(core.receiptOnSaleState(target,report,[olderStart,{...olderFailure,outcome:'UNCERTAIN'}]).canStart,false);
});
test('confirmed receipt, already on sale, zero stock and incomplete evidence', () => {
  const rec=receipt(id,barcode,4);
  const [target]=core.receiptOnSaleTargets(draftId,[rec,{result_snapshot:{actualOrderEvidenceReconciled:true,draftId}}]);
  assert.equal(target.quantity,4);
  assert.match(core.receiptOnSaleState(target,report,[]).message,/덮어쓰기/);
  for(const patch of [{exactInventoryQuantity:0},{salesCoverageReady:false},{manualStatusOnly:true},{syncBlocked:true},{latestSyncOutcome:'UNCERTAIN'}]) {
    assert.equal(core.receiptOnSaleState(target,{...report,rows:[{...row,...patch}]},[]).canStart,false);
  }
  assert.throws(()=>core.receiptOnSaleTargets(draftId,[{...rec,result_snapshot:{...rec.result_snapshot,draftId:'other'}}]));
  assert.throws(()=>core.receiptOnSaleTargets(draftId,[{...rec,result_snapshot:{...rec.result_snapshot,receiptLineCount:2}}]));
  const later=receipt(id.replace('33333333','44444444'),barcode,2,'2026-11-22');
  const [latest]=core.receiptOnSaleTargets(draftId,[later,rec]);
  assert.equal(latest.quantity,6);assert.notEqual(latest.jobId,jobId);
  const prior=core.receiptOnSaleState(latest,report,[{outcome:'STARTED',jobId,barcode}]);
  assert.equal(prior.jobId,jobId);assert.equal(prior.state,'STARTED');assert.equal(prior.canStart,false);
});
test('each approved goods key and lane must have a distinct original popup receipt', () => {
  const expected=['OPTION_SEND:10001','PRODUCT_SALE_STATUS_SEND:10001'];
  assert.ok(core.receiptOnSaleProof(evidence(),expected,jobId));
  for (const mutate of [
    e=>e.stockStateGroupReceipts.pop(),
    e=>e.stockStateGroupReceipts[1].goodsKeys.push('19999'),
    e=>e.stockStateGroupReceipts[0].evidence.originalSubmitReceipt.submitControlVerified=false,
    e=>e.stockStateGroupReceipts[0].evidence.originalSubmitReceipt.receiptKey='another job',
    e=>e.stockPlanComplete=false,
  ]) { const e=evidence();mutate(e);assert.equal(core.receiptOnSaleProof(e,expected,jobId),false); }
});
function harness({receiptRow=receipt(id,barcode,4),stockReport=report,estimates=new Map(),prepare,identity,indexed,live}={}){
  const dbRows=[{...receiptRow,status:'SUCCEEDED',operation_type:'CHINA_ORDER_COMMITMENT_EVENT',source:'ops-center-internal-china-receipt'}], ids=new Set();
  const db={from(){const predicates=[];
    const get=(r,k)=>k==='result_snapshot->>draftId'?r.result_snapshot.draftId:k==='input_snapshot->>jobId'?r.input_snapshot.jobId:r[k];
    const q={select(){return q},eq(k,v){predicates.push(r=>get(r,k)===v);return q},in(k,v){predicates.push(r=>v.includes(r[k]));return q},order(){return q},
      range:async()=>({data:structuredClone(dbRows.filter(r=>predicates.every(fn=>fn(r)))),error:null})};return q;}};
  const store=loadModule('../src/lib/receiptOnSaleStore.ts',{
    '@/lib/supabase/admin':{createSupabaseAdminClient:async()=>db},'./internalChinaReceiptFollowupCore':followup,
    './monthlyPriceCore':{purchaseRunDraftId:d=>d},'./receiptOnSaleCore':core,
    './inventoryStockAuthoritativeReport':{loadAuthoritativeInventoryStockReport:async()=>({report:stockReport})},
    './inventoryStockEstimateBaselines':{loadLatestInventoryStockEstimates:async()=>estimates},
    './confirmedInboundVoucherStore':{postedId:d=>d,readInboundRecord:async()=>({fingerprint:'verified',hash:'a'.repeat(64)})},
    './productMasterInventoryIdentity':{requireProductMasterInventoryIdentity:identity ?? (async code=>({...row,barcode:code,modelNo:'AAA005',productName:'상품'}))},
    './shopling/shoplingBcodeIndex':{loadIndexedShoplingGoodsKeys:indexed},
    './monthlyPriceShopling':{readMonthlyLiveProduct:live},
    './shopling/shoplingGoodsKeyTransmission':loadModule('../src/lib/shopling/shoplingGoodsKeyTransmission.ts',{}),
    './shopling/shoplingStockBatchService':{prepareShoplingStockBatch:prepare ?? (async()=>({products:[{goodsKey:'10001',productSaleStatus:'B',options:[{},{}],finalizeBarcode:barcode,parentDesiredStatus:'ON_SALE'}],items:[{stockBatchPlan:'signed'}]}))},
    './inventoryStockControl':{normalizeShoplingStockSyncInput:r=>r,SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE:'sync',
      storeInventoryOperation:async o=>{if(ids.has(o.sourceEventId))return {duplicate:true};ids.add(o.sourceEventId);
        dbRows.push({status:'SUCCEEDED',operation_type:o.operationType,correlation_id:o.correlationId,input_snapshot:o.snapshot});return {duplicate:false}}}
  });return {store,dbRows};
}
test('a lost claim response returns only the same original pre-dispatch plan to its requester', async () => {
  const {store, dbRows} = harness();
  const key = '0a111111-bb22-4333-8345-000000000001';
  const claim = () => store.claimReceiptOnSale(draftId, jobId, false, key);
  const [first, duplicate] = await Promise.all([claim(), claim()]);
  assert.deepEqual(JSON.parse(JSON.stringify(first.job)), JSON.parse(JSON.stringify(duplicate.job)));
  assert.equal(JSON.stringify((await claim()).job), JSON.stringify(first.job));
  assert.equal(dbRows.filter(row => row.input_snapshot.outcome === 'STARTED').length, 1);
  await assert.rejects(store.claimReceiptOnSale(draftId, jobId, false, key.replace(/1$/, '2')));
  await assert.rejects(store.claimReceiptOnSale('other', jobId, false, key));
  await store.finishReceiptOnSale(draftId, {jobId, barcode, outcome:'SUCCEEDED', evidence:evidence()});
  await assert.rejects(claim());
});
test('two concurrent claims dispatch once, reload holds unknown success, exact original receipt recovers without resend',async()=>{
  const {store}=harness();
  assert.equal((await store.readReceiptOnSaleStatus('other')).length,0);
  await assert.rejects(store.claimReceiptOnSale('other',jobId));
  const results=await Promise.allSettled([store.claimReceiptOnSale(draftId,jobId),store.claimReceiptOnSale(draftId,jobId)]);
  assert.equal(results.filter(r=>r.status==='fulfilled'&&r.value.job?.stockBatchPlan==='signed').length,1);
  assert.equal((await store.readReceiptOnSaleStatus(draftId))[0].state,'STARTED');
  await store.finishReceiptOnSale(draftId,{jobId,barcode,outcome:'SUCCEEDED',evidence:{stockPlanComplete:true}});
  assert.equal((await store.readReceiptOnSaleStatus(draftId))[0].state,'HELD');
  await assert.rejects(store.claimReceiptOnSale(draftId,jobId));
  await store.finishReceiptOnSale(draftId,{jobId,barcode,outcome:'SUCCEEDED',evidence:evidence()});
  assert.equal((await store.readReceiptOnSaleStatus(draftId))[0].state,'ACCEPTED');
  await assert.rejects(store.claimReceiptOnSale(draftId,jobId));
});
test('Shopling original acceptance releases pricing while market failures stay visible and cannot be replayed',async()=>{
  const {store}=harness();await store.claimReceiptOnSale(draftId,jobId);
  await store.finishReceiptOnSale(draftId,{jobId,barcode,outcome:'SUCCEEDED',evidence:{...evidence(),marketFailureCount:2}});
  const [r]=await store.readReceiptOnSaleStatus(draftId);
  assert.equal(r.state,'ACCEPTED');assert.match(r.message,/마켓 실패 표시 2건/);assert.equal(r.canStart,false);
  await store.assertReceivedOptionsTransmitted(draftId,[barcode]);
  await assert.rejects(store.claimReceiptOnSale(draftId,jobId));
});
test('posted physical receipt claims a status-only signed plan with no invented current quantity',async()=>{
  const {store,dbRows}=harness({receiptRow:physicalReceipt(),stockReport:{state:'READY',rows:[]}});
  const {job}=await store.claimReceiptOnSale(draftId,jobId);
  assert.equal(job.stockBatchPlan,'signed');assert.equal(job.manualStatusOnly,true);
  assert.equal(job.inventoryQuantityKnown,false);assert.equal(job.exactInventoryQuantity,undefined);
  assert.equal(dbRows.at(-1).input_snapshot.evidence.stockBasis,'PHYSICAL_RECEIPT');
});
test('purchase workspace includes the real extension bridge alongside both entry points',()=>{
  const page=readFileSync('src/app/china-order-manager/page.tsx','utf8');
  assert.match(page,/<StockSyncHF15Bridge \/>/);
  assert.match(page,/<MonthlyPricePanel month=\{selectedMonth\} draftId=\{selectedDraftId\}/);
  const step=readFileSync('src/components/china-order-manager/MonthlyPricePanel.tsx','utf8');
  assert.match(step,/<ReceiptOnSalePanel draftId=\{draftId\}/);
  const ui=readFileSync('src/components/china-order-manager/InternalChinaReceiptPanel.tsx','utf8');
  assert.match(ui,/runInboundReceiptOnSaleSync\(\s*draftId, setNotice/);
});

function hf102Evidence(job) {
  const original = evidence(job);
  Object.assign(original,{code:'SHOPLING_HF102_MARKET_PLAN_ACCEPTED',responsibilityReceiptAccepted:true});
  original.stockStateGroupReceipts.forEach((leg,index) => {
    const proof=leg.evidence.originalSubmitReceipt;
    const child=job+'/a21/'+index+'/0';
    proof.receiptKey=proof.assignmentOwnerKey=[child,child,proof.productKind,proof.goodsKeyQuery].join(':');
  });
  return original;
}
test('BBC4-3 receipt delivery reads only this job, rejects partial proof, and accepts duplicate delivery once',async()=>{
  const {store,dbRows}=harness();
  const claim=await store.claimReceiptOnSale(draftId,jobId);
  assert.equal(claim.job.receiptDraftId,draftId);
  dbRows.push({...dbRows.at(-1),input_snapshot:{...dbRows.at(-1).input_snapshot,jobId:'another'}});
  assert.equal((await store.readReceiptJournal(draftId,false,jobId)).length,1);
  const body={jobId,barcode,outcome:'SUCCEEDED',finishedAt:Date.now(),receiptDelivery:true,evidence:hf102Evidence(jobId)};
  await assert.rejects(store.finishReceiptOnSale(draftId,{...body,evidence:{}}));
  await assert.rejects(store.finishReceiptOnSale(draftId,{...body,barcode:'BBC4-4'}));
  assert.ok(dbRows.every(r=>r.input_snapshot.outcome!=='UNCERTAIN'));
  const results=await Promise.all([store.finishReceiptOnSale(draftId,body),store.finishReceiptOnSale(draftId,body)]);
  assert.ok(results.every(r=>r.outcome==='SUCCEEDED'));
  const saved=dbRows.filter(r=>r.input_snapshot.outcome==='SUCCEEDED');
  assert.equal(saved.length,1); assert.equal(saved[0].input_snapshot.evidence.workerFinishedAt,body.finishedAt);
  assert.ok(saved[0].input_snapshot.evidence.opsReceivedAt>=body.finishedAt);
});
test('HF102 child plan accepts exact ordered popup receipts and repairs only the old rejected success once',async()=>{
  const expected=['OPTION_SEND:10001','PRODUCT_SALE_STATUS_SEND:10001'];
  assert.equal(core.receiptOnSaleProof(hf102Evidence(jobId),expected,jobId),true);
  for(const corrupt of [
    e=>e.stockStateGroupReceipts.reverse(),
    e=>e.stockStateGroupReceipts.pop(),
    e=>{const p=e.stockStateGroupReceipts[0].evidence.originalSubmitReceipt;p.receiptKey=p.assignmentOwnerKey=p.receiptKey.replaceAll('/0/0','/0/1')},
    e=>{const leg=e.stockStateGroupReceipts[1];leg.acceptedPopupTabId=leg.evidence.originalSubmitReceipt.popupTabId=5},
  ]) {const e=hf102Evidence(jobId);corrupt(e);assert.equal(core.receiptOnSaleProof(e,expected,jobId),false);}
  const {store,dbRows}=harness();
  await store.claimReceiptOnSale(draftId,jobId);
  const old=hf102Evidence(jobId);old.stockPlanComplete=false;
  await store.finishReceiptOnSale(draftId,{jobId,barcode,outcome:'SUCCEEDED',evidence:old});
  assert.deepEqual([...await store.reconcileReceiptOnSale(draftId)],[barcode]);
  assert.deepEqual([...await store.reconcileReceiptOnSale(draftId)],[]);
  assert.equal(dbRows.filter(r=>r.input_snapshot.outcome==='STARTED').length,1);
  assert.equal((await store.readReceiptOnSaleStatus(draftId))[0].state,'ACCEPTED');
});
test('preflight holds skip normal continue, verify the current warehouse color before requeue without dispatch',async()=>{
  let color='검정', starts=0;
  const {store,dbRows}=harness({receiptRow:physicalReceipt(),stockReport:{state:'READY',rows:[]},
    identity:async (code,mode)=>{assert.equal(mode,'warehouseLocation');return {...row,barcode:code,catalogBarcode:'000000000708',optionName:'색상: 카키',modelNo:'AAA189'}},
    prepare:async()=>{starts++;return {products:[{goodsKey:'10001',productSaleStatus:'B',options:[{barcode,selection:[{title:'색상',value:color}]},{}],finalizeBarcode:barcode,parentDesiredStatus:'ON_SALE'}],items:[{stockBatchPlan:'signed'}]}}});
  assert.equal((await store.claimReceiptOnSale(draftId,jobId)).job,null);
  const held=(await store.readReceiptOnSaleStatus(draftId))[0];assert.equal(held.canStart,false);assert.equal(held.canRecheck,true);
  await assert.rejects(store.claimReceiptOnSale(draftId,jobId));assert.equal(starts,1);
  await store.claimReceiptOnSale(draftId,jobId,true);assert.equal(dbRows.filter(r=>r.input_snapshot.outcome==='PREFLIGHT_HELD').length,1);
  color='카키';await store.claimReceiptOnSale(draftId,jobId,true);
  assert.equal((await store.readReceiptOnSaleStatus(draftId))[0].state,'PENDING');
  assert.equal(dbRows.filter(r=>r.input_snapshot.outcome==='STARTED').length,0);
});
test('supplemental obsolete keys need both a missing index entry and an empty live product lookup',async()=>{
  for(const scenario of ['deleted','indexed','live']){
    const {store}=harness({stockReport:{state:'READY',rows:[{...row,goodsKeys:['119253','10001']}]},
      indexed:async()=>scenario==='indexed'?['119253','10001']:['10001'],live:async()=>scenario==='live'?[{goods_key:'119253',sale_status:'B'}]:[],
      prepare:async ([job])=>{if(job.goodsKeys.includes('119253'))throw Error('SHOPLING_STOCK_BATCH_PRODUCT_MISSING:119253');
        return {products:[{goodsKey:'10001',productSaleStatus:'B',options:[{},{}],finalizeBarcode:barcode,parentDesiredStatus:'ON_SALE'}],items:[{stockBatchPlan:'signed'}]}}});
    const result=await store.claimReceiptOnSale(draftId,jobId);
    if(scenario==='deleted')assert.deepEqual(result.job.goodsKeys,['10001']);else assert.equal(result.job,null);
  }
});

test('unresolved popup protects overlapping listing keys, independent keys stay eligible',async()=>{
  for(const [key,blocked] of [['10001',true],['20002',false]]){
    const {store,dbRows}=harness();
    for(const outcome of ['STARTED','UNCERTAIN'])dbRows.push({status:'SUCCEEDED',operation_type:'sync',correlation_id:'receipt-onsale:'+draftId,
      input_snapshot:{jobId:'other-job',barcode:'BAC2-1',outcome,evidence:{expected:['OPTION_SEND:'+key]}}});
    const result=await store.claimReceiptOnSale(draftId,jobId);
    assert.equal(result.job===null,blocked);
    if(blocked)assert.match(result.message,/BAC2-1/);
  }
});

test('every received B-code needs its full accepted listing scope and both price/option submissions',async()=>{
  const {receiptPriceCoverage}=await import('../src/lib/receiptPriceCoverage.ts');
  const rows=[{barcode:'A',state:'ACCEPTED',expectedGoodsKeys:['11','12']},{barcode:'B',state:'PENDING',message:'대기'},
    {barcode:'C',state:'ACCEPTED',expectedGoodsKeys:[]}];
  const item={goodsKey:'11',state:'TRANSMITTED',candidate:{options:[{barcode:'A'}]},
    transmission:{completionBasis:'SHOPLING_SUBMIT',result:'SHOPLING_PRICE_OPTION_SUBMITTED'}};
  assert.deepEqual(receiptPriceCoverage(rows,[item]).map(x=>x.complete),[false,false,false]);
  assert.match(receiptPriceCoverage(rows,[item])[0].message,/12/);
  assert.equal(receiptPriceCoverage(rows,[item,{...item,goodsKey:'12',state:'VERIFIED'}])[0].complete,false);
  assert.equal(receiptPriceCoverage(rows,[item,{...item,goodsKey:'12'}])[0].complete,true);
});
