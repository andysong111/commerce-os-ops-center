import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = name => readFileSync("public/shopling-stock-state-sync/" + name, "utf8");
const envelope = vm.runInNewContext(script("receipt-delivery.js") + "\ninboundReceiptEnvelope");
const origin = "https://ops.example";
const parent = { jobId: "receipt-onsale:test:BBC4-3", barcode: "BBC4-3", receiptDraftId: "fast-purchase-draft:5cabcbeeffd1b884a074",
  receiptOrigin: origin, desiredStatus: "ON_SALE", stockBatchPlan: "signed", inboundAutoOnSale: true };
const raw = { job: {stockStateCoalescedJobsHf87:[parent]}, jobId: parent.jobId+"/a21/1/0", finishedAt:1234, outcome:"SUCCEEDED",
  evidence:{code:"SHOPLING_HF102_MARKET_PLAN_ACCEPTED",stockPlanComplete:true,stockStateGroupReceipts:[{acceptedAt:1233}]} };
test("durable delivery is scoped to the original inbound parent and a complete worker result", () => {
  const entry = envelope(raw);
  assert.equal(entry.body.jobId,parent.jobId);
  assert.equal(entry.body.evidence.sharedA21OwnerJobId,raw.jobId);
  assert.equal(entry.body.evidence.stockStateGroupReceipts[0].acceptedAt,1233);
  assert.equal(envelope({...raw, outcome:"UNCERTAIN"}), null);
  assert.equal(envelope({...raw, job:{stockStateCoalescedJobsHf87:[parent,parent]}}),null);
  for (const patch of [{inboundAutoOnSale:false},{desiredStatus:"SOLD_OUT"},{receiptOrigin:""},{receiptDraftId:"other"}])
    assert.equal(envelope({...raw, job:{stockStateCoalescedJobsHf87:[{...parent,...patch}]}}),null);
});
test("a network failure, tab restart and lost acknowledgement replay only finish to the same origin", async () => {
  const {key,body} = envelope(raw);
  const other = key.replace(origin,"https://other.example");
  const data = {[key]:body,[other]:body}, calls=[], notifications=[];
  let status=503;
  const flush = () => new Promise(resolve=>setImmediate(resolve));
  function attach() {
    const listeners = {};
    const win = {addEventListener:(name,fn)=>{listeners[name]=fn;},postMessage:msg=>notifications.push(msg)};
    win.top=win;
    vm.runInNewContext(script("content-inbound-receipt-delivery.js"), {window:win, location:{origin}, navigator:{}, AbortSignal,
      setTimeout:()=>1,chrome:{storage:{onChanged:{addListener(){}},local:{getKeys:async()=>Object.keys(data),
        get:async k=>({[k]:data[k]}),remove:async k=>{delete data[k];}}}},
      fetch:async(url,init)=>{assert.equal(url,"/api/china-order-manager/receipt-on-sale");
        calls.push(JSON.parse(init.body)); return {ok:status===200,json:async()=>({ok:true,outcome:"SUCCEEDED"})};}
    });
    return listeners;
  }
  attach();await flush();
  assert.ok(data[key]);assert.equal(notifications.length,0);
  status=200;
  const freshTab=attach();await flush();freshTab.online();await flush();
  assert.deepEqual(calls.map(c=>[c.action,c.jobId]),Array(2).fill(["finish",parent.jobId]));
  assert.equal(data[key],undefined);assert.ok(data[other]);assert.equal(notifications.length,1);
});
test("the first observed balanced popup result is timed separately for each signature", () => {
  let now=10;
  const ctx=vm.createContext({Date:{now:()=>++now},document:{readyState:"complete"}});
  const observe=vm.runInContext(script("result-observation.js")+"\nobserveInboundResultTable",ctx);
  observe("처리중입니다");assert.equal(ctx.__commerceInboundTableTime,undefined);
  const heading="쇼핑몰 상품상태 변경 전송 결과입니다 ";
  observe(heading+"총건수:2 성공건수:1 실패건수:0");assert.equal(ctx.__commerceInboundTableTime,undefined);
  observe(heading+"총건수:2 성공건수:1 실패건수:1");
  observe(heading+"총건수:2 성공건수:1 실패건수:1");assert.equal(ctx.__commerceInboundTableTime.observedAt,11);
  observe(heading+"총건수:3 성공건수:2 실패건수:1");assert.equal(ctx.__commerceInboundTableTime.observedAt,12);
});
