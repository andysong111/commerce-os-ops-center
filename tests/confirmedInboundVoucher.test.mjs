import test from "node:test";
import {loadPurchaseCycleModule as load, receiptId} from "./helpers/purchaseCycleHarness.mjs";
import assert from "node:assert/strict";
import { allocateOrderFen } from "../local-agent/mobile-work-center/inbound-schedule.mjs";
import { buildConfirmedInboundVoucher } from "../src/lib/confirmedInboundVoucher.ts";
import { readPurchasePlanningFx } from "../src/lib/purchasePlanningFx.ts";

test("shared freight and original order total are allocated to the last fen reproducibly", () => {
  const weights = [
    { barcode: "A", amount: 11 },
    { barcode: "B", amount: 11 },
    { barcode: "C", amount: 30 },
  ];
  const shares = allocateOrderFen(100, weights);
  assert.equal(
    [...shares.values()].reduce((a, b) => a + b, 0),
    100,
  );
  assert.deepEqual(allocateOrderFen(100, weights.reverse()), shares);
  assert.throws(() => allocateOrderFen(100, [{ barcode: "A", amount: 0 }]));
});
const draftId = "fast-purchase-draft:" + "1".repeat(20);
const scopeHash = "sha256:" + "2".repeat(64);
const physicalHash = "sha256:" + "3".repeat(64);
const physicalRow = (orderNo, barcode, expected, received, i) => ({
  orderNo,
  barcode,
  expected,
  received,
  applicationNo: "APP",
  rowNo: i,
  status: received ? "RECEIVED" : "DISPOSED",
});
const make = () => {
  const rows = [
    physicalRow("o1", "BAA1-1", 10, 15, 1),
    physicalRow("o2", "BAA1-1", 8, 0, 2),
    physicalRow("o3", "BAA1-2", 10, 8, 3),
    physicalRow("o4", "BAA1-3", 4, 0, 4),
  ];
  const lines = rows
    .filter((r) => r.received)
    .map((r, i) => ({
      orderNo: r.orderNo,
      barcode: r.barcode,
      ordered: r.expected,
      received: r.received,
      pricingBasisFen: 10000,
      platform: i ? "TAOBAO" : "1688",
    }));
  const orders = lines.map((r) => ({
    orderNo: r.orderNo,
    pricingBasisFen: 10000,
    nativeOrderAmountFen: 9500,
  }));
  return {
    source: {
      draftId,
      scopeHash,
      currency: "CNY",
      amountUnit: "fen",
      forwarderInvoiceKrw: 4600,
      lines,
      orders,
      excluded: rows
        .filter((r) => !r.received)
        .map((r) => ({ orderNo: r.orderNo, barcodes: [r.barcode] })),
    },
    physical: {
      draftId,
      cycleMonth: "2026-11",
      snapshotHash: physicalHash,
      evidenceHash: scopeHash,
      quantity: 23,
      rows,
    },
    invoice: { amountKrw: 4600, revision: "invoice-1" },
  };
};
const build = ({ source, physical, invoice }) =>
  buildConfirmedInboundVoucher(source, physical, invoice, "legacy-v1");
test("November ECB voucher uses the saved unrounded quote once on both platforms and reproduces its stored proof", () => {
  const { source, physical, invoice } = make();
  const fx = { source: "ECB", date: "2026-11-30", baseKrwPerCny: 1449.87 / 7.2472 };
  const compute = quote => buildConfirmedInboundVoucher(source, physical, invoice, quote);
  const voucher = compute(fx);
  assert.equal(voucher.schema, "confirmed-inbound-pricing-v2");
  assert.equal(voucher.feeMultiplier1688, 1);
  assert.equal(Math.ceil(voucher.rate), 211);
  const cost = Math.round(100 * fx.baseKrwPerCny * 1.05 / 10 + 4600 / 2 / 10);
  assert.deepEqual(voucher.items.map(row => row.unitCostKrw), [cost, cost]);
  assert.equal(compute(JSON.parse(JSON.stringify(voucher.planningFx))).hash, voucher.hash);
  assert.notEqual(compute({ ...fx, date: "2026-11-29" }).hash, voucher.hash);
  for (const invalid of [undefined, null, 230, { ...fx, baseKrwPerCny: 0 }])
    assert.throws(() => compute(invalid), /INBOUND_VOUCHER_SAVED_FX/);
});
test("stage uses the stored draft quote, pins it for replay and blocks missing or cross-cycle quotes", async () => {
  const { source, physical, invoice } = make();
  const fx = { source: "ECB", date: "2026-11-30", baseKrwPerCny: 1449.87 / 7.2472 };
  let draft = { cycleMonth: physical.cycleMonth, planningFx: fx };
  const records = new Map();
  const table = () => ({
    select() { return this; },
    eq(_key, id) { this.id = id; return this; },
    maybeSingle() { return { data: records.get(this.id) }; },
    upsert(row) { records.set(row.source_event_id, row); return {}; },
  });
  const store = load("src/lib/confirmedInboundVoucherStore.ts", {
    "@/lib/supabase/admin": { createSupabaseAdminClient: async () => ({ from: table }) },
    "@/lib/confirmedInboundVoucher": { buildConfirmedInboundVoucher },
    "@/lib/internalChinaOndolpassReceiptObservation": { loadInternalChinaOndolpassReceiptContext: async () =>
      ({ observation: physical, cycleMonth: physical.cycleMonth, evidenceHash: physical.evidenceHash }) },
    "@/lib/ondolpassPhysicalReceipt": { physicalReceiptFromObservation: x => x },
    "@/lib/ondolpassPhysicalReceiptStore": { physicalReceiptRecorded: async () => true },
    "@/lib/internalChinaForwarderInvoice": { loadForwarderInvoice: async () => invoice },
    "@/lib/internalChinaPurchaseDraft": { loadStoredInternalChinaPurchaseDraftForCost: async () => draft },
    "@/lib/purchasePlanningFx": { readPurchasePlanningFx },
    "@/lib/internalChinaReceiptFollowupCore": { receiptRecord: x => x, validInternalReceiptId: x => Boolean(x) },
  });
  const staged = await store.stageInboundProposal(draftId, source, false);
  draft = { cycleMonth: "2026-12", planningFx: fx };
  await assert.rejects(store.stageInboundProposal(draftId, source, true), /SCOPE/);
  draft = null;
  await assert.rejects(store.stageInboundProposal(draftId, source, true), /SAVED_FX/);
  const replay = await store.loadInboundProposal(draftId);
  assert.equal(replay.voucher.hash, staged.hash);
  assert.equal(replay.voucher.feeMultiplier1688, 1);
  assert.equal(records.size, 1);
});
test("priced inbound keeps checkout quantity as the unit-cost divisor and credits only physical stock", () => {
  const x = make(),
    v = build(x);
  assert.equal(v.items.length, 2);
  assert.equal(v.quantity, 23);
  assert.equal(
    v.items[0].unitCostKrw,
    Math.round((23184 / 10) * (1 + 4600 / 46184)),
  );
  assert.equal(
    v.items[1].unitCostKrw,
    Math.round((23000 / 10) * (1 + 4600 / 46184)),
  );
  x.physical.rows[0].received = x.source.lines[0].received = 10;
  x.physical.quantity = 18;
  assert.deepEqual(
    build(x).items.map((i) => i.unitCostKrw),
    v.items.map((i) => i.unitCostKrw),
  );
  assert.notEqual(build(x).hash, v.hash);
});
test("canonical proof survives JSONB key reordering and changes when source identity or policy changes", () => {
  const x = make(),
    v = build(x);
  x.source.lines.reverse();
  x.source.orders.reverse();
  x.source.excluded.reverse();
  x.source.lines = x.source.lines.map((row) =>
    Object.fromEntries(Object.entries(row).reverse()),
  );
  assert.equal(build(x).hash, v.hash);
  x.invoice.revision = "invoice-2";
  assert.notEqual(build(x).hash, v.hash);
});
test("rejects missing or duplicate allocations, an increased order amount, stale scope, and missing disposals", () => {
  for (const mutate of [
    (x) => x.source.lines.pop(),
    (x) => x.source.lines.push(x.source.lines[0]),
    (x) => x.source.lines[0].received++,
    (x) => x.source.orders.pop(),
    (x) => x.source.orders[0].pricingBasisFen++,
    (x) => (x.source.orders[0].nativeOrderAmountFen = 11000),
    (x) => x.source.excluded.pop(),
    (x) => x.source.excluded.push(x.source.excluded[0]),
    (x) => (x.source.scopeHash = "stale"),
    (x) => x.invoice.amountKrw++,
    (x) => (x.source.lines[0].pricingBasisFen = -1),
  ]) {
    const x = make();
    mutate(x);
    assert.throws(() => build(x), /INBOUND_VOUCHER_/);
  }
});

test("posting persists every stock event and its price proof atomically and a retry only verifies the first receipt",async()=>{
  const input=make(), voucher=build(input), dbRows=[], calls=[];
  const evidence={lines:input.physical.rows.map(r=>({...r,quantity:r.expected,modelNo:"MODEL",saleOption:"size"}))};
  const commitments=[...new Set(evidence.lines.map(r=>r.barcode))].map(barcode=>({barcode,sourceRunId:draftId,sourceSystem:"fast-purchase-mvp",sourceLineId:barcode,status:"RESERVED",receivedQuantity:0}));
  let rejectWrite=true;
  const table={select(){return this;},eq(){return this;},order(){return this;},range(){return {data:[]};},limit(){return {data:[]};},
    insert(rows){if (rejectWrite) return {error:true}; calls.push("insert");dbRows.push(...rows);return {error:null};}};
  const service=load("src/lib/postConfirmedInboundVoucher.ts",{
    "./receiptStockStore": { prepareReceiptStock: async () => [] },
    "@/lib/chinaOrderLedger":{CHINA_ORDER_EVENT_OPERATION_TYPE:"CHINA_ORDER_COMMITMENT_EVENT",buildChinaOrderLedgerSummary:()=>({commitments,invalidEventCount:0}),normalizeChinaOrderCommitmentEvent:v=>v},
    "@/lib/confirmedInboundVoucherStore":{loadInboundProposal:async()=>({voucher,evidence,receiptId}),inboundStore:async()=>({from:()=>table}),
      readInboundRecord:async id=>dbRows.find(r=>r.source_event_id===id)?.result_snapshot,postedId:id=>"posted:"+id,verifyPostedInbound:async(_id,_hash,fingerprint)=>assert.equal(fingerprint,physicalHash),lockInboundProposal:async()=>{}},
    "@/lib/inboundLocations":{readInboundLocations:async keys=>new Map(keys.map(k=>[k.barcode,{sourceBarcode:k.barcode,barcode:({"BAA1-1":"BAA1-2","BAA1-2":"BAA1-1"})[k.barcode]||k.barcode,modelNo:k.modelNo,skuId:"sku-"+k.barcode,catalogBarcode:k.barcode}]))},
    "@/lib/inboundReceiptMode":{claimInboundReceiptMode:async(id,mode)=>{assert.equal(id,draftId);assert.equal(mode,"CONFIRMED_PHYSICAL");}},
    "@/lib/internalChinaReceiptFollowupCore":{internalChinaReceiptOrderItemId:()=>1},
    "@/lib/internalChinaReceiptFollowup":{retryInternalChinaReceiptFollowup:async()=>{assert.ok(dbRows.length);calls.push("verify");return {state:"VERIFIED",fingerprint:physicalHash};}},
    "@/lib/sourcingReceiptBridge":{sourcingMetadataFromCommitmentPayload:()=>null}
  });
  const preview=await service.postConfirmedInboundVoucher(draftId,voucher.hash,true);
  assert.equal(preview.relocated.length,2);
  assert.equal(dbRows.length,0);
  await assert.rejects(service.postConfirmedInboundVoucher(draftId,voucher.hash),/WRITE/);
  assert.deepEqual(calls,[]);
  rejectWrite=false;
  const a=await service.postConfirmedInboundVoucher(draftId,voucher.hash);
  const b=await service.postConfirmedInboundVoucher(draftId,voucher.hash);
  assert.deepEqual(a,b);assert.deepEqual(calls,["insert","verify","verify"]);
  assert.equal(dbRows.filter(r=>r.result_snapshot.receivedNow>0).length,2);
  assert.equal(dbRows.find(r=>r.input_snapshot.barcode==="BAA1-3").result_snapshot.disposed,true);
  for(const [source,target] of [["BAA1-1","BAA1-2"],["BAA1-2","BAA1-1"]]){
    const saved=dbRows.find(r=>r.result_snapshot.pricingSourceBarcode===source).result_snapshot;
    const original=voucher.items.find(i=>i.barcode===source);
    assert.equal(saved.barcode,target);
    assert.equal(saved.receivedNow,original.received);
    assert.equal(saved.receiptCost.unitCostKrw,original.unitCostKrw);
  }
  assert.equal(dbRows.at(-1).result_snapshot.quantity,23);
  assert.equal(dbRows.at(-1).result_snapshot.ordered,32);
  await assert.rejects(service.postConfirmedInboundVoucher(draftId,"stale"),/CHANGED/);
});
