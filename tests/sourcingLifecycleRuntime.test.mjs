import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import { internalChinaReceiptOrderItemId, MAX_RECEIPT_LINES } from '../src/lib/internalChinaReceiptFollowupCore.ts';
import {
  MAX_CHINA_PRODUCT_LINKS,
  normalizeChinaProductUrl,
  readChinaLinkUsage,
  readChinaPurchaseLink,
} from '../public/product-launch-tracker-app/lib/china-product-links.mjs';
import {
  summarizeStoredReceiptReplay,
  validReceiptRequestId,
} from '../src/domain/china-receipt-request.ts';

// Run the actual checked-in production functions with explicit, isolated I/O.
// No application imports, real credentials, or external fetches enter these tests.
async function load(path, exported, dependencies) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8');
  const withoutImports = source.replace(/^import[\s\S]*?from ["'][^"']+["'];\s*/gm, '');
  const js = stripTypeScriptTypes(withoutImports).replace(/^export\s+(?=(?:async\s+)?function|const)/gm, '');
  return new Function(...Object.keys(dependencies), '"use strict";\n' + js + '\nreturn ' + exported + ';')(...Object.values(dependencies));
}
const clone = value => structuredClone(value);
const receiptId = '11111111-1111-4111-8111-111111111111';
const intakeId = '22222222-2222-4222-8222-222222222222';
const outboxId = '33333333-3333-4333-8333-333333333333';
const ownerId = '44444444-4444-4444-8444-444444444444';
const input = () => ({ intakeId, receiptId, barcode:'BBA8-1', modelNumber:'AAA1000', productName:'소싱 수납함', unitCostKrw:2500, saleOption:'검정', chinaOption:'黑色', supplierLink:'https://detail.1688.com/offer/123456.html', sourceLineId:'draft:line' });

async function launchBackend(options = {}) {
  let stored = { updated_at:'2026-09-20T01:00:00.000Z', state_payload:{schemaVersion:3,items:[]}};
  const normalized = new Map(), calls = [];
  let lost = options.loseWriteOnce, syncFailure = options.failSyncOnce, numberFailure = options.failNumberOnce, injected = false;
  const dependencies = {
    MAX_CHINA_PRODUCT_LINKS,
    normalizeChinaProductUrl,
    readChinaLinkUsage,
    readChinaPurchaseLink,
    temporaryOpsIdentity: () => ({userId:ownerId,email:'fixture@example.test'}),
    getProductLaunchAdminConfig: () => ({ok:true,value:{supabaseUrl:'https://fixture.test',secretKey:'synthetic-only'}}),
    readProductLaunchState: async () => options.missingState ? null : clone(stored),
    readProductLaunchNormalizedItemsByModelNumbers:async (_c,_o,models)=>[...normalized.values()].filter(i=>models.includes(i.modelNumber)).map(clone),
    readProductLaunchNormalizedItem: async (_c,_o,id) => clone(normalized.get(id) || null),
    readProductLaunchNormalizedWorkspace: async () => options.missingWorkspace ? null : {normalized_read_enabled:true},
    normalizeNewProductLaunchState: value => clone(value),
    withProductLaunchListSnapshot: value => ({...clone(value),productLaunchListSnapshot:{summaries:value.items.map(({id})=>({id}))}}),
    createSupabaseAdminHeaders: () => ({'content-type':'application/json'}),
    syncProductLaunchNormalizedChangedItems: async (_c,_o,state,_updated,ids) => {
      calls.push('normalize');
      if (syncFailure) {syncFailure=false;throw Error('SYNC_OFFLINE');}
      for (const id of ids) normalized.set(id,clone(state.items.find(i=>i.id===id)));
      return {synced:true};
    },
    fetch: async (raw,init) => {
      const url = new URL(raw);
      if (url.pathname.endsWith('/rpc/ensure_product_launch_item_option_barcode_nos')) {
        calls.push('number');
        if (numberFailure) {numberFailure=false;return Response.json({}, {status:503});}
        const item = normalized.get(JSON.parse(init.body).p_item_id);
        if (item) for(const option of item.orderOptions || []) option.optionBarcodeNo ||= '000000001001';
        return Response.json({ok:true});
      }
      if (url.pathname.endsWith('/rpc/apply_sourcing_receipt_launch_item')) {
        const body=JSON.parse(init.body);
        assert.equal(body.p_expected,stored.updated_at);
        assert.equal(body.p_receipt,body.p_item.orderOptions.find(o=>o.sourcingIntakeId===body.p_intake).receiptId);
        assert.equal(body.p_barcode,body.p_item.orderOptions.find(o=>o.sourcingIntakeId===body.p_intake).barcode);
        assert.equal(body.p_summary.id,body.p_item.id);
        calls.push('receipt-item');
        stored.state_payload.items = stored.state_payload.items.map(i=>i.id===body.p_item.id?clone(body.p_item):i);
        stored.updated_at = new Date(Date.parse(stored.updated_at)+1).toISOString();
        return Response.json([{updated_at:stored.updated_at}]);
      }
      assert.equal(url.pathname,'/rest/v1/product_launch_tracker_states');
      assert.equal(url.searchParams.get('owner_id'),'eq.'+ownerId);
      assert.equal(init.method,'PATCH');
      calls.push('compare-swap');
      if (options.alwaysConflict) return Response.json([]);
      if (options.concurrentEdit && !injected) {
        injected = true;
        stored.state_payload.items.push({id:'unrelated',modelNumber:'AAA999',barcode:'BBA7-1',notes:'동시 사용자 편집 보존',trackerRowNumber:7});
        stored.updated_at = new Date(Date.now()+1).toISOString();
      }
      if (url.searchParams.get('updated_at') !== 'eq.'+stored.updated_at) return Response.json([]);
      const body = JSON.parse(init.body);
      stored = {...stored,...body};
      if (lost) {lost=false;throw Error('RESPONSE_LOST_AFTER_COMMIT');}
      return Response.json([clone(stored)]);
    },
  };
  const run=await load('../src/lib/sourcingLaunchMaterialization.ts','materializeSourcingLaunchItem',dependencies);
  const runReserved=await load('../src/lib/sourcingLaunchMaterialization.ts','materializeSourcingReservedLaunchItem',dependencies);
  return {run,runReserved,calls,normalized,get stored(){return stored;}};
}

test('reserved sourcing creates one inbound-pending launch item and receipt upgrades that same item',async()=>{
  const b=await launchBackend();
  const reserved={...input(),receiptId:undefined,outboxId,sourceConfirmedAt:'2026-11-01T12:44:16.346Z'};
  await b.runReserved(reserved);
  const before=b.normalized.get(intakeId);
  assert.equal(b.stored.state_payload.items.length,1);
  assert.equal(before.source.lifecycleStatus,'RESERVED');
  assert.equal(before.source.outboxId,outboxId);
  assert.equal(before.source.sourceConfirmedAt,reserved.sourceConfirmedAt);
  assert.equal(before.orderOptions[0].supplierLink,reserved.supplierLink);
  assert.equal(before.notes,'신규소싱 확정 · 입고 대기');
  assert.equal(before.workBatch,'신규소싱확정');

  await b.run({...input(),outboxId,receivedAt:'2026-10-06T02:00:00.000Z'});
  assert.equal(b.calls.filter(call => call === 'number').length, 1);
  assert.equal(b.calls.filter(call => call === 'receipt-item').length, 1);
  const after=b.normalized.get(intakeId);
  assert.equal(b.stored.state_payload.items.length,1);
  assert.equal(after.id,before.id);
  assert.equal(after.source.lifecycleStatus,'RECEIVED');
  assert.equal(after.source.receiptId,receiptId);
  assert.equal(after.source.sourceConfirmedAt,reserved.sourceConfirmedAt);
  assert.equal(after.notes,'신규소싱 입고확정 · 출시 준비');
  assert.equal(after.workBatch,'신규소싱입고');
});

test('same model adds distinct sourcing options to one launch item and replays without duplication',async()=>{
  const b=await launchBackend();
  const secondIntake='55555555-5555-4555-8555-555555555555';
  const secondOutbox='66666666-6666-4666-8666-666666666666';
  const secondReceipt='77777777-7777-4777-8777-777777777777';
  await b.runReserved({...input(),receiptId:undefined,outboxId});
  b.normalized.get(intakeId).options=['운영자 별칭'];
  b.normalized.get(intakeId).optionLabels=['운영자 별칭'];
  await b.runReserved({...input(),intakeId:secondIntake,receiptId:undefined,outboxId:secondOutbox,barcode:'BBA1-1',saleOption:'대형 블랙',chinaOption:'加大黑色'});
  await b.runReserved({...input(),intakeId:secondIntake,receiptId:undefined,outboxId:secondOutbox,barcode:'BBA1-1',saleOption:'대형 블랙',chinaOption:'加大黑色'});

  assert.equal(b.stored.state_payload.items.length,1);
  const item=b.normalized.get(intakeId);
  assert.equal(item.modelNumber,'AAA1000');
  assert.equal(item.orderOptions.length,2);
  assert.deepEqual(item.orderOptions.map(option=>option.barcode),['BBA8-1','BBA1-1']);
  assert.deepEqual(item.orderOptions.map(option=>option.sourcingIntakeId),[intakeId,secondIntake]);
  assert.deepEqual(item.source.sourcingIntakeIds,[intakeId,secondIntake]);
  assert.deepEqual(item.options,['운영자 별칭','대형 블랙']);

  const secondReceiptInput={...input(),intakeId:secondIntake,receiptId:secondReceipt,outboxId:secondOutbox,barcode:'BBA1-1',saleOption:'대형 블랙',chinaOption:'加大黑色'};
  const grouped=await b.run(secondReceiptInput);
  assert.equal(grouped.itemId,intakeId);
  assert.equal(grouped.intakeId,secondIntake);
  assert.equal(grouped.receiptId,secondReceipt);
  const proofCalls=b.calls.length;
  const compareSwaps=b.calls.filter(call=>call==='compare-swap').length;
  await b.run(secondReceiptInput);
  assert.equal(b.calls.length,proofCalls);
  assert.equal(b.calls.filter(call=>call==='compare-swap').length,compareSwaps);
  assert.equal(b.normalized.get(intakeId).orderOptions[1].lifecycleStatus,'RECEIVED');
});

test('actual materializer recovers an optimistic-lock collision without deleting another user edit',async()=>{
  const b=await launchBackend({concurrentEdit:true});await b.run(input());
  assert.equal(b.stored.state_payload.items.length,2);
  assert.equal(b.stored.state_payload.items.find(i=>i.id==='unrelated').notes,'동시 사용자 편집 보존');
  assert.equal(b.normalized.get(intakeId).trackerRowNumber,8);
  assert.equal(b.calls.filter(x=>x==='compare-swap').length,2);
});

test('adding a sourcing option appends its supplier URL as a purchase alternate and retains the explicit detail source', async () => {
  const backend = await launchBackend();
  await backend.runReserved({ ...input(), receiptId: undefined, outboxId });
  const row = backend.normalized.get(intakeId);
  const purchase = input().supplierLink;
  const detailPageUrl = 'https://detail.1688.com/offer/123457.html';
  const originalAlternate = 'https://detail.1688.com/offer/123458.html';
  const newAlternate = 'https://detail.1688.com/offer/123459.html';
  const detailSource = { primaryUrl: detailPageUrl, urls: [detailPageUrl], resultId: 'existing-result' };
  row.chinaLinkUsage = { commonUrl: '', purchaseUrl: purchase, detailPageUrl, purchaseAlternates: [originalAlternate] };
  row.chinaProductLinks = [purchase, originalAlternate];
  row.detailPageSource = detailSource;
  const newIntake = {
    ...input(),
    intakeId: '55555555-5555-4555-8555-555555555555',
    outboxId: '66666666-6666-4666-8666-666666666666',
    receiptId: undefined,
    barcode: 'BBA1-1',
    saleOption: '대형 블랙',
    supplierLink: newAlternate,
  };
  await backend.runReserved(newIntake);
  await backend.runReserved(newIntake);
  const saved = backend.normalized.get(intakeId);
  assert.deepEqual(saved.chinaLinkUsage, {
    commonUrl: '', purchaseUrl: purchase, detailPageUrl, purchaseAlternates: [originalAlternate, newAlternate],
  });
  assert.deepEqual(saved.chinaProductLinks, [purchase, originalAlternate, newAlternate]);
  assert.deepEqual(saved.detailPageSource, detailSource);
});
test('actual materializer serializes two concurrent new source items through compare-and-swap',async()=>{
  const b=await launchBackend();
  const second={...input(),intakeId:'55555555-5555-4555-8555-555555555555',modelNumber:'AAA1001',barcode:'BBA8-2'};
  await Promise.all([b.run(input()),b.run(second)]);
  assert.equal(b.stored.state_payload.items.length,2);assert.equal(b.normalized.size,2);
  assert.equal(new Set(b.stored.state_payload.items.map(i=>i.trackerRowNumber)).size,2);
});
test('actual materializer repairs a lost legacy write response without issuing another product identity',async()=>{
  const b=await launchBackend({loseWriteOnce:true});
  await assert.rejects(b.run(input()),/RESPONSE_LOST/);assert.equal(b.stored.state_payload.items.length,1);assert.equal(b.normalized.size,0);
  await b.run(input());assert.equal(b.stored.state_payload.items.length,1);assert.equal(b.normalized.size,1);
  assert.equal(b.calls.filter(x=>x==='compare-swap').length,1);
});
test('actual materializer retries only missing normalized state after an interrupted mirror',async()=>{
  const b=await launchBackend({failSyncOnce:true});await assert.rejects(b.run(input()),/SYNC_OFFLINE/);
  await b.run(input());assert.equal(b.stored.state_payload.items.length,1);assert.equal(b.normalized.get(intakeId).modelNumber,'AAA1000');
});
test('actual materializer does not overwrite a later name, asset, category or physical move',async()=>{
  const b=await launchBackend();await b.run(input());
  const edited=b.normalized.get(intakeId);edited.productName='운영자 수정 상품명';edited.barcode='BBA7-3';edited.shoplingCategory='수납';edited.detailPageAsset={html:'<p>edited</p>'};
  const normalizations=b.calls.filter(x=>x==='normalize').length;
  await b.run(input());assert.equal(b.calls.filter(x=>x==='normalize').length,normalizations);
  assert.equal(b.normalized.get(intakeId).productName,'운영자 수정 상품명');
  assert.equal(b.normalized.get(intakeId).barcode,'BBA7-3');
  assert.deepEqual(b.normalized.get(intakeId).detailPageAsset,{html:'<p>edited</p>'});
});
test('actual materializer fails closed on absent source state or absent normalized workspace',async()=>{
  for(const options of [{missingState:true},{missingWorkspace:true}]){const b=await launchBackend(options);await assert.rejects(b.run(input()),/STATE_UNAVAILABLE|WORKSPACE_REQUIRED/);assert.deepEqual(b.calls,[]);}
});
test('actual materializer never falls back to a blind overwrite after repeated concurrent saves',async()=>{
  const b=await launchBackend({alwaysConflict:true});await assert.rejects(b.run(input()),/CONCURRENT_SAVE_RETRY/);
  assert.equal(b.calls.filter(x=>x==='compare-swap').length,4);assert.equal(b.normalized.size,0);assert.equal(b.stored.state_payload.items.length,0);
});
test('actual materializer repairs numbering failure without resetting saved work or generating another item',async()=>{
  const b=await launchBackend({failNumberOnce:true});await assert.rejects(b.run(input()),/OPTION_BARCODE_PENDING/);
  await b.run(input());assert.equal(b.stored.state_payload.items.length,1);assert.equal(b.normalized.size,1);
  assert.equal(b.normalized.get(intakeId).orderOptions[0].optionBarcodeNo,'000000001001');
});

async function receiptBackend(options={}) {
  const calls=[],stored=[];
  const draftId='fast-purchase-draft:0123456789abcdef0123';
  const commitment={sourceSystem:'fast-purchase-mvp',sourceRunId:draftId,sourceLineId:draftId+':BBA8-1',barcode:'BBA8-1',reservedAt:'2026-09-02T00:00:00.000Z',updatedAt:'2026-09-03T00:00:00.000Z',committedQuantity:5,orderedQuantity:options.unordered?0:5,receivedQuantity:0,cancelledQuantity:0,openQuantity:5,latestPayload:options.ordinary?{}:{sourcingConfirmed:true}};
  const meta={...input(),outboxId};
  const run=await load('../src/lib/internalChinaReceipt.ts','recordInternalChinaReceipt',{
    createHash,randomUUID:()=>receiptId,
    internalChinaReceiptOrderItemId,MAX_RECEIPT_LINES,
    summarizeStoredReceiptReplay,validReceiptRequestId,
    CHINA_ORDER_EVENT_OPERATION_TYPE:'CHINA_ORDER_COMMITMENT_EVENT',
    claimInboundReceiptMode:async(id,mode)=>{assert.equal(id,draftId);assert.equal(mode,'PURCHASE_PAYMENT');},
    loadChinaOrderLedger:async()=>({error:null,commitments:[commitment]}),
    normalizeChinaOrderCommitmentEvent:x=>x,
    buildInternalChinaActualPurchaseCostDraft:({baseDraft})=>baseDraft,
    loadInternalChinaFreightBarcodeCompletion:async()=>({cycleMonth:'2026-09',itemCount:1,matchedItemCount:1}),
    loadInternalChinaFreightBarcodeReceiptEvidence:async value=>({...value,lines:[{barcode:'BBA8-1',quantity:5}]}),
    loadInternalChinaMonthlyPurchaseSummary:async()=>options.unordered?null:{cycleMonth:'2026-09'},
    selectInternalChinaPurchaseSummaryForDraft:value=>value?{cycleMonth:'2026-09',orderCount:1,lineCount:1,actualOrderPaidCny:50,assignedLineCount:1,unassignedLineCount:0,lines:[{barcode:'BBA8-1',quantity:5,goodsPaidCny:50,orderNumber:'673842',supplierLink:'https://detail.1688.com/offer/1.html',chinaOption:'단품',assigned:true}]}:null,
    resolveInternalChinaReceiptOrderEvidence:({commitments,purchase})=>purchase?{ok:true,error:null,recoveredLegacyLineCount:commitments[0].orderedQuantity>0?0:1,cancelledReservationBarcodes:[],lines:commitments.map(row=>({...row,orderedQuantity:5,openQuantity:5,recoveredFromPurchaseEvidence:row.orderedQuantity<=0}))}:{ok:false,error:'CHINA_RECEIPT_ACTUAL_ORDER_EVIDENCE_REQUIRED',lines:[],recoveredLegacyLineCount:0,cancelledReservationBarcodes:[]},
    loadInternalChinaPurchaseDraft:async()=>({exchangeRateKrwPerCny:230,lines:[{barcode:'BBA8-1',modelNo:meta.modelNumber,saleOption:meta.saleOption,unitPriceCny:10,quantity:5,freightGroupId:'',domesticChinaFreightCny:5}]}),
    prepareReceiptStock:async () => [], pendingReceiptReconciliations:async rows => rows,
    loadInternalChinaDraftWithQuantityOverrides:async x=>x,
    koreanMonthLabel:x=>x,seoulCalendarMonth:x=>x.slice(0,7),
    sourcingMetadataFromCommitmentPayload:p=>p.sourcingConfirmed?meta:null,
    createSupabaseAdminHeaders:()=>({'content-type':'application/json'}),
    process:{env:{NEXT_PUBLIC_SUPABASE_URL:'https://fixture.test',SUPABASE_SECRET_KEY:'synthetic-only'}},
    retryInternalChinaReceiptFollowup:async id=>{calls.push('followup');assert.equal(id,receiptId);assert.equal(stored.length,1);if(options.failFollowup)throw Error('SOURCING_LAUNCH_NORMALIZED_PENDING');return {state:'VERIFIED'};},
    fetch:async(raw,init={})=>{
      assert.ok(raw.startsWith('https://fixture.test/rest/v1/commerce_operation_runs?'));
      if (!init.method || init.method === 'GET') {
        const url=new URL(raw);
        if (url.searchParams.has('result_snapshot->>receiptId')) {
          return Response.json(stored.map(row=>({result_snapshot:clone(row.result_snapshot)})));
        }
        return Response.json([]);
      }
      calls.push('store');
      if(options.failStore)return Response.json({}, {status:503});
      stored.push(...JSON.parse(init.body));
      return Response.json([{source_event_id:stored[0].source_event_id}]);
    },
  });
  return{run,calls,stored,input:{requestId:receiptId,draftId,cycleMonth:'2026-09',lines:[{barcode:'BBA8-1',quantity:2}]}};
}
test('actual receipt function never activates warehouse or launch after a failed durable write',async()=>{
  const b=await receiptBackend({failStore:true});await assert.rejects(b.run(b.input),/CHINA_RECEIPT_STORE_FAILED/);assert.deepEqual(b.calls,['store']);assert.equal(b.stored.length,0);
});
test('actual receipt function persists frozen source proof and cost before running followup',async()=>{
  const b=await receiptBackend();const result=await b.run(b.input);assert.deepEqual(b.calls,['store','followup']);
  assert.equal(result.productMasterSynced,true);assert.equal(result.launchMaterializedCount,1);
  assert.equal(b.stored[0].result_snapshot.sourcing.intakeId,intakeId);
  assert.equal(b.stored[0].result_snapshot.receiptCost.quantity,2);
  assert.equal(b.stored[0].result_snapshot.receiptCost.unitCostKrw,2530);
  assert.equal(b.stored[0].input_snapshot.status,'PARTIALLY_RECEIVED');
});
test('actual receipt function reports pending after artifact failure but does not reinsert receipt quantity',async()=>{
  const b=await receiptBackend({failFollowup:true});const result=await b.run(b.input);
  assert.equal(result.productMasterSynced,false);assert.equal(result.launchMaterializationError,'SOURCING_LAUNCH_NORMALIZED_PENDING');
  assert.equal(b.stored.length,1);assert.deepEqual(b.calls,['store','followup']);
});
test('actual receipt function rejects a sourced item without exact paid-order evidence before any write',async()=>{
  const b=await receiptBackend({unordered:true});await assert.rejects(b.run(b.input),/ACTUAL_ORDER_EVIDENCE_REQUIRED/);assert.deepEqual(b.calls,[]);
});
test('actual ordinary replenishment keeps original receipt accounting and has no launch creation',async()=>{
  const b=await receiptBackend({ordinary:true});const result=await b.run(b.input);assert.equal(result.launchMaterializedCount,0);assert.equal(b.stored[0].result_snapshot.sourcing,null);assert.equal(result.receivedNow,2);
});
test('actual receipt function rejects duplicate B-code lines before any writes',async()=>{
  const b=await receiptBackend();b.input.lines.push({...b.input.lines[0]});await assert.rejects(b.run(b.input),/DUPLICATE_BARCODE/);assert.deepEqual(b.calls,[]);
});


test('actual receipt function replays a lost-response retry without inserting quantity twice',async()=>{
  const b=await receiptBackend();
  const first=await b.run(b.input);
  const second=await b.run(b.input);
  assert.equal(first.receiptId,receiptId);assert.equal(second.receiptId,receiptId);
  assert.equal(first.receivedNow,2);assert.equal(second.receivedNow,2);
  assert.equal(b.stored.length,1);
  assert.deepEqual(b.calls,['store','followup','followup']);
});
