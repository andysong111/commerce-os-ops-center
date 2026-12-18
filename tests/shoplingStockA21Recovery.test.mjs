import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./monthly-price-module.mjs";
import * as recovery from "../src/lib/shoplingStockA21Recovery.ts";
import * as launch from "../src/lib/shoplingStockLaunchPlan.ts";
import * as command from "../src/lib/shoplingDirectCommand.ts";
import * as preflight from "../src/lib/shoplingStockBatchPreflight.ts";

const barcodes = ["BGG1-1", "BAG4-1", "BCH7-1", "BAC3-2"];
const requestId = "unified-command:inventory-unified-batch:source";
const desiredSince = "2026-12-18T09:29:56.514Z";
const current = new Map(barcodes.map(barcode => [barcode, {modelNo: "AAA", exactInventoryQuantity: 0, latestSyncOutcome:"FAILED"}]));
const keys = [["119841","119842"],["119607","119608"],["118042","118043"],["120017","120018"]];
const latest = { requestId, items: barcodes.map((barcode,i) => ({
  barcode, jobId: "job"+i, modelNo:"AAA", productKind:"SINGLE", desiredStatus:"SOLD_OUT", mode:"REPLAY",
  state:"FAILED", directOperatorCommand:true, desiredSince, stockBatchPlan:"original", stockBatchDependencies:[],
}))};
const transmissionKind = "PRODUCT_SALE_STATUS_SEND";
const events = latest.items.flatMap(({jobId, barcode, productKind, desiredStatus},i) => {
  const e = {jobId, barcode, desiredStatus, productKind, occurredAt:desiredSince};
  const goodsKeys = keys[i];
  const group = {goodsKeys, optionCounts:Object.fromEntries(goodsKeys.map(k=>[k,1])), effectiveProductKind:productKind, desiredStatus, transmissionKind};
  return [{...e,outcome:"STARTED"}, {...e,outcome:"FAILED",evidence:{
    stage:"A21_LIST", canonicalStage:"SEARCH_SUBMITTED", code:"A21_GOODSKEY_RESULT_MISSING",
    attempt:1, autoRetry:false, stockPlanComplete:false, stoppedGroup:0, completedStockPlanLegs:[],
    remainingTransmissionGroups:[group], history:[
      {stage:"A21_LIST", transmissionGroups:[{batchCount:1, goodsKeyCount:2, transmissionKind}],
        stockStateApiEvidence:goodsKeys.map(matchedGoodsKey=>({barcode, matchedGoodsKey, goodsOptionCount:1, desiredStatus, productReceipt:{statusAfter:"C"}}))},
      {stage:"A21_LIST", canonicalStage:"SEARCH_SUBMITTED"},
    ],
  }}];
});
const source = recovery.a21RecoveryFor(latest,current,events);
const products = keys.flatMap((group,i)=>group.map(goodsKey=>({
  goodsKey, productSaleStatus:"C", finalizeBarcode:barcodes[i], parentDesiredStatus:"SOLD_OUT", options:[{barcode:barcodes[i]}],
})));

test("HF108 recovery excludes prior receipts, partial attempts, extra commands and status changes", () => {
  assert.deepEqual(source.barcodes,barcodes);
  assert.deepEqual(source.targets.map(t=>t.keys),keys);
  assert.equal(recovery.a21RecoveryFor(latest,current,[...events,events[0]]),null);
  for (const override of [{stage:"WAIT_A21_RESULT"},{popupObserved:true},{originalSubmitReceipt:{}},
    {completedStockPlanLegs:["PRODUCT"]},{stoppedGroup:1},{attempt:2},{history:[]},{remainingTransmissionGroups:[]}]) {
    const copy=structuredClone(events);
    Object.assign(copy[1].evidence,override);
    assert.equal(recovery.a21RecoveryFor(latest,current,copy),null);
  }
  for (const state of ["STARTED","SUCCEEDED","UNCERTAIN","BLOCKED"]) {
    const copy=structuredClone(latest);
    copy.items[1].state=state;
    assert.equal(recovery.a21RecoveryFor(copy,current,events),null);
  }
  for (const sample of [products.slice(1),[...products,products[0]],products.map(p=>({...p,productSaleStatus:"B"})),
    products.map(p=>({...p,goodsKey:"999999"}))]) {
    assert.throws(()=>recovery.verifyA21RecoveryProducts(source.targets,sample));
  }
});

test("HF108 explicit operator action inserts one replay command, no stock reset, and checks persisted scope before launch", async () => {
  const writes=[];
  let persisted;
  let failReadback=false;
  const route=loadModule("../src/app/api/inventory-stock-control/retransmission/a21/route.ts",{
    "@/lib/opsLoginBypass":{isSameOriginOpsRequest:()=>true},
    "@/lib/inventoryStockAuthoritativeReport":{loadAuthoritativeInventoryStockReport:async()=>({report:{state:"READY"}})},
    "@/lib/inventoryShoplingRetransmission":{
      SHOPLING_STOCK_RETRANSMISSION_REQUEST_OPERATION_TYPE:"REPLAY",
      loadShoplingStockRetransmissionState:async()=>persisted ?
        {latest:{requestId:persisted.requestId,items:persisted.items.slice(failReadback?1:0).map(i=>({...i,state:"PENDING"}))}} :
        {latest,a21Recovery:source},
    },
    "@/lib/inventoryStockBulkStore":{storeInventoryOperationBatch:async(rows,options)=>{
      assert.equal(options.requireNewCommand,true);
      writes.push(...rows); persisted=rows[0].snapshot;
    }},
    "@/lib/productMasterInventoryIdentity":{loadProductMasterInventoryIdentities:async()=>latest.items.map(i=>({...i,state:"READY"}))},
    "@/lib/shoplingDirectCommand":command,
    "@/lib/shopling/shoplingStockBatchService":{prepareShoplingStockBatch:async input=>({
      products, items:input.map(i=>({...i,stockBatchPlan:"fresh-"+i.barcode,dependencies:[]})),
    })},
    "@/lib/shoplingStockBatchPreflight":preflight,
    "@/lib/shoplingStockA21Recovery":recovery,
    "@/lib/shoplingStockLaunchPlan":launch,
  });
  const post=async(overrides={})=>route.POST(new Request("https://local.invalid/replay",{method:"POST",body:JSON.stringify({
    batchId:source.batchId,sourceRequestId:requestId,barcodes,extensionVersion:"0.6.68",...overrides,
  })}));
  for(const change of [{extensionVersion:"0.6.67"},{barcodes:barcodes.slice(1)},{barcodes:[...barcodes,"BBD3-1"]},{sourceRequestId:"other"}]) {
    assert.equal((await post(change)).status,409);
  }
  assert.equal(writes.length,0);
  const result=await (await post()).json();
  assert.deepEqual(command.verifyDirectStockCommand(source.batchId,barcodes,[],result).map(j=>j.barcode),barcodes);
  assert.equal((await post()).status,409);
  assert.deepEqual(writes.map(w=>w.operationType),["REPLAY"]);
  assert.ok(writes[0].snapshot.items.every(i=>i.desiredSince===desiredSince && i.stockBatchPlan==="fresh-"+i.barcode));
  persisted=undefined;
  failReadback=true;
  assert.equal((await post()).status,409);
});
