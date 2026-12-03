import assert from "node:assert/strict";
import test from "node:test";
import { receiptStockOpening, valueReceiptStock, selectReceiptSellingCost } from "../src/lib/receiptStockCost.ts";
import { loadPurchaseCycleModule as load } from "./helpers/purchaseCycleHarness.mjs";

const barcode = "BBE6-3", modelNo = "AAA508";
const basis = (receiptId, day, receivedQuantity, openingQuantity, openingUnitCostKrw, previousReceiptId = null) => ({
  version: 1, barcode, modelNo, receiptId, receivedAt: `2026-12-${day}T00:00:00.000Z`, receivedQuantity,
  openingQuantity, openingUnitCostKrw, previousReceiptId, startBaseline: !previousReceiptId,
});
const cost = (b, unitCostKrw) => ({ barcode, receiptIds: [b.receiptId], quantity: b.receivedQuantity, unitCostKrw, closedAt: b.receivedAt });
const master = { inventoryVerified: true, inventoryRequiresReview: false, inventoryQuantity: 10, hasConfirmedReceiptCost: true, latestConfirmedReceiptCostKrw: 7848, latestCostKrw: 11000 };
test("quantity weighted opening balance uses actual receipt costs and never the bouncer launch estimate", () => {
  const first = basis("r1","05",100,10,11000);
  assert.equal(valueReceiptStock([cost(first,20000)],[first])[0].unitCostKrw,19182);
  const opening = receiptStockOpening(undefined,undefined,master);
  assert.equal(opening.openingUnitCostKrw,7848);
  assert.equal(valueReceiptStock([cost(first,20000)],[{...first,...opening}])[0].unitCostKrw,18895);
  assert.throws(()=>receiptStockOpening(undefined,undefined,{...master,hasConfirmedReceiptCost:false}));
});
test("estimate opens at the physical receipt only, and managed stock waits for exact sales coverage", () => {
  const first = basis("r1","05",100,0,null);
  assert.deepEqual(receiptStockOpening(undefined,undefined,{...master,inventoryVerified:false,inventoryQuantity:999}),
    {openingQuantity:0,openingUnitCostKrw:null,startBaseline:true});
  assert.throws(()=>receiptStockOpening(first,{salesCoverageReady:false},master));
  assert.deepEqual(receiptStockOpening(first,{salesCoverageReady:true,exactInventoryQuantity:0},master),
    {openingQuantity:0,openingUnitCostKrw:null,startBaseline:false});
  assert.equal(valueReceiptStock([cost(first,20000)],[first])[0].unitCostKrw,20000);
});
test("later receipts carry the prior unrounded average for only the remaining units, including a later freight correction", () => {
  const a = basis("a","05",100,10,11000), b = basis("b","06",5,2,null,"a");
  const costs = [cost(a,20000),cost(b,8000)];
  const [first,second] = valueReceiptStock(costs,[b,a]);
  assert.equal(second.unitCostKrw, Math.round((2*(2110000/110)+5*8000)/7));
  assert.equal(selectReceiptSellingCost(first,second),second);
  assert.equal(selectReceiptSellingCost(second,{...cost(a,35000),closedAt:"2026-12-31T00:00:00.000Z"}),second);
  assert.equal(valueReceiptStock([cost(a,22000),cost(b,8000)],[a,b])[1].unitCostKrw,Math.round((2*(2310000/110)+40000)/7));
  assert.equal(costs[0].unitCostKrw,20000);
  assert.throws(()=>valueReceiptStock([cost(b,8000)],[a,b]));
  assert.throws(()=>valueReceiptStock(costs,[a,a,b]));
  assert.deepEqual(valueReceiptStock(costs,[]),costs);
});
test("the stock report counts its opening receipt once, subtracts subsequent sales and adds the next delivery", async () => {
  const at="2026-12-03T00:00:00.000Z", later="2026-12-04T00:00:00.000Z";
  const take={eventId:"receipt-stock:first:"+barcode, receiptId:"first",receiptEventKey:"key:first",barcode,modelNo,occurredAt:at,baselineQuantity:100,observationSource:"RECEIPT",productKind:"SINGLE"};
  const receipt=(id,time,qty)=>({source_event_id:"key:"+id,started_at:time,input_snapshot:{barcode,sourceSystem:"test",sourceLineId:id,occurredAt:time,status:"RECEIVED",orderedQuantity:qty,receivedQuantity:qty},result_snapshot:{pricingVoucherHash:null,receivedNow:String(qty)}});
  const data={INVENTORY_STOCKTAKE_BASELINE_EVENT:[{input_snapshot:take}],CHINA_ORDER_COMMITMENT_EVENT:[receipt("first",at,100),receipt("second",later,50)]};
  const db={from(){let op;return {select(){return this},eq(k,v){if(k==="operation_type")op=v;return this},order(){return this},limit:async()=>({data:data[op]??[]})}}};
  const service=load("src/lib/inventoryStockControl.ts",{
    "@/lib/chinaOrderLedger":{CHINA_ORDER_EVENT_OPERATION_TYPE:"CHINA_ORDER_COMMITMENT_EVENT"},
    "@/lib/productDecisionLiveRefresh":{}, "@/lib/stage8CanonicalSalesEventSnapshot":{},
    "@/lib/shoplingStockResponsibility":{}, "@/lib/supabase/admin":{createSupabaseAdminClient:async()=>db}});
  const report=await service.loadInventoryStockControlReport({planning:{products:[]},canonicalSales:{
    state:"READY_READ_ONLY",coverageStartAt:at,coverageEndAt:later,events:[{barcode,validSale:true,occurredAt:later,quantity:4}]}});
  assert.equal(report.rows[0].exactInventoryQuantity,146);
  assert.equal(report.rows[0].receivedSinceReset,50);
  assert.equal(report.rows[0].baselineQuantity,100);
});
test("two partial deliveries sharing one final freight cost use the quantity before each delivery", () => {
  const a=basis("a","05",60,10,11000), b=basis("b","07",40,7,null,"a");
  const aggregate={...cost(a,20000),receiptIds:["a","b"],quantity:100};
  const [priced]=valueReceiptStock([aggregate],[a,b]);
  assert.equal(priced.unitCostKrw,Math.round((7*((110000+1200000)/70)+800000)/47));
  assert.throws(()=>valueReceiptStock([{...aggregate,quantity:101}],[a,b]));
});
test("receipt transaction prepares a single predecessor claim and exact opening for the matching SKU; a replay cannot create another opening", async () => {
  let prior=null;
  const db={from(){return {select(){return this},eq(){return this},in(){return this},order(){return this},range:async()=>({data:prior?[{result_snapshot:prior}]:[]})}}};
  const stock={barcode,modelNo,salesObservedBefore:new Date(Date.now()-2000).toISOString(),productKind:"OPTION",salesCoverageReady:true,exactInventoryQuantity:10};
  const service=load("src/lib/receiptStockStore.ts",{
    "./supabase/admin":{createSupabaseAdminClient:async()=>db},
    "./purchaseCycleStockReport":{loadPurchaseCycleStockReport:async()=>({rows:prior?[stock]:[],blockers:[]})},
    "./productMasterInventoryCostReadiness":{loadProductMasterInventoryCostReadiness:async()=>({contentFingerprint:"hash",generatedAt:new Date().toISOString(),rows:[{...master,barcode,inventoryVerified:false}]})},
    "./inventoryStockSalesTailCoverage":{readSalesBeforeReceipt:async targets=>new Map(targets.map(row=>[row.barcode,2]))},
    "./receiptStockCost":{receiptStockOpening}
  });
  const op=(id,day)=>({source_event_id:"key:"+id,actor_type:"OPS_OPERATOR",input_snapshot:{},result_snapshot:{barcode,receivedNow:100,cumulativeReceived:100,draftId:id,
    receiptCost:{barcode,modelNumber:modelNo,optionName:"단품 그레이",receiptId:id,receivedAt:`2026-12-${day}T00:00:00.000Z`,quantity:100,unitCostKrw:20000}}});
  const row=op("a","05"), [claim,opening]=await service.prepareReceiptStock([row]);
  assert.equal(opening.input_snapshot.baselineQuantity,100);
  assert.equal(opening.input_snapshot.receiptEventKey,row.source_event_id);
  assert.equal(row.result_snapshot.receiptCost.unitCostKrw,20000);
  assert.equal(row.result_snapshot.stockBasis.openingQuantity,0);
  const [contender]=await service.prepareReceiptStock([op("b","06")]);
  assert.equal(contender.source_event_id,claim.source_event_id);
  prior={...row.result_snapshot.stockBasis,receivedAt:"2026-01-01T00:00:00.000Z"};
  const successor=await service.prepareReceiptStock([op("b","06")]);
  assert.equal(successor.length,1);
  assert.equal(successor[0].result_snapshot.previousReceiptId,"a");
  assert.equal(successor[0].result_snapshot.openingQuantity,8);
  assert.equal(successor[0].input_snapshot.soldBeforeReceipt,2);
  await assert.rejects(service.prepareReceiptStock([row]));
  const planning = await service.managedReceiptStockForPlanning();
  assert.equal(planning({...master,barcode,inventoryQuantity:999}).inventoryQuantity,10);
  stock.salesCoverageReady=false;
  const stale=planning({...master,barcode,inventoryQuantity:999});
  assert.equal(stale.inventoryVerified,false);
  assert.equal(stale.inventoryRequiresReview,true);
  assert.equal(stale.inventoryBaselineKind,"RECEIPT_STOCK");
});
