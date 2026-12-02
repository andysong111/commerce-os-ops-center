import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { unzipSync, strFromU8 } from "fflate";

const tools = createRequire(path.join(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser", "package.json"));
const temp = await mkdtemp(path.join(os.tmpdir(), "inbound-hf106-"));
const output = path.join(temp, "route.cjs");
await tools("esbuild").build({entryPoints:["src/app/api/shopling-stock-state-sync/download-hf106/route.ts"],
  bundle:true, platform:"node", format:"cjs", outfile:output});
const route = createRequire(import.meta.url)(output);
const response = await route.GET(new Request("http://localhost/download"));
assert.equal(response.status,200);
const zip = new Uint8Array(await response.arrayBuffer());
await writeFile(path.join(temp,"stock.zip"),zip);
const files = unzipSync(zip);
const extension = path.join(temp,"extension");
for (const [key,bytes] of Object.entries(files)) {
  const file=path.join(extension,key);
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(file,bytes);
}
assert.equal(JSON.parse(strFromU8(files["manifest.json"])).version,"0.6.66");
const origin="https://commerce-os-ops-center.vercel.app";
const draftId="fast-purchase-draft:5cabcbeeffd1b884a074", barcode="BBC4-3", jobId="receipt-onsale:fixture:"+barcode;
const parent={jobId,barcode,receiptDraftId:draftId,receiptOrigin:origin,inboundAutoOnSale:true,desiredStatus:"ON_SALE",stockBatchPlan:"signed-fixture"};
const child={...parent,jobId:jobId+"/a21/1/0",stockStateCoalescedJobsHf87:[parent]};
const lastKey="commerceOsShoplingStockStateSyncLastResultV013";
const entries={};
const source=strFromU8(files["background-v020.js"]);
const finish=vm.runInNewContext(source.slice(source.indexOf("function inboundReceiptEnvelope("),source.indexOf("async function shoplingTabs("))+"\nfinish",
  {chrome:{storage:{local:{set:async o=>Object.assign(entries,o)}},alarms:{clear:async()=>true}},
   LAST_RESULT_KEY:lastKey,ALARM_NAME:"fixture",VERSION:"0.6.66",saveActive:async()=>{},currentGoodsKey:()=>"101",broadcast:async()=>{}});
await finish({job:child,stage:"WAIT_A21_RESULT",startedAt:Date.now()-2000},"SUCCEEDED","fixture",{
  code:"SHOPLING_HF102_MARKET_PLAN_ACCEPTED",stockPlanComplete:true,stockStateGroupReceipts:[{acceptedAt:Date.now()-100}],
});
assert.equal(Object.keys(entries).length,2);
const ctx=await tools("playwright").chromium.launchPersistentContext(path.join(temp,"profile"),{
  channel:"chromium",headless:true,...(process.env.RECEIPT_EXTENSION_CHROMIUM ? {executablePath:process.env.RECEIPT_EXTENSION_CHROMIUM} : {}),
  args:["--disable-extensions-except="+extension,"--load-extension="+extension,"--host-resolver-rules=MAP * 127.0.0.1","--disable-background-networking"]});
try {
  const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker",{timeout:15000});
  assert.equal(await worker.evaluate(()=>chrome.runtime.getManifest().version),"0.6.66");
  await worker.evaluate(rows=>chrome.storage.local.set(rows),entries);
  const calls=[];
  let allow=false, externalWrites=0;
  await ctx.route("**/*",async r=>{
    const req=r.request(),u=new URL(req.url());
    if(u.origin===origin && u.pathname==="/api/china-order-manager/receipt-on-sale" && req.method()==="POST"){
      calls.push(req.postDataJSON());
      return r.fulfill({status:allow?200:503,json:allow?{ok:true,outcome:"SUCCEEDED"}:{ok:false}});
    }
    if(req.method()!=="GET") externalWrites++;
    if(u.origin===origin && u.pathname==="/inbound-fixture") return r.fulfill({contentType:"text/html",body:"<title>Fixture</title>"});
    return r.abort();
  });
  const page=await ctx.newPage();
  await page.goto(origin+"/inbound-fixture");
  for(let i=0; !calls.length && i<100; i++) await new Promise(r=>setTimeout(r,50));
  assert.ok(calls.length);
  const pending="inboundReceipt:"+origin+"/"+draftId+"/"+jobId;
  assert.ok(await worker.evaluate(async key=>(await chrome.storage.local.get(key))[key],pending));
  await page.close();allow=true;
  const resumed=await ctx.newPage();
  await resumed.addInitScript(()=>{window.results=[];window.addEventListener("message",e=>{
    if(e.data?.type==="COMMERCE_OS_SHOPLING_STOCK_SYNC_RESULT_HF27") window.results.push(e.data.jobId);
  });});
  await resumed.goto(origin+"/inbound-fixture");
  await resumed.waitForFunction(()=>window.results.length>0);
  for(let i=0;i<100;i++){
    if(!await worker.evaluate(async key=>(await chrome.storage.local.get(key))[key],pending)) break;
    await new Promise(r=>setTimeout(r,50));
  }
  assert.equal(await worker.evaluate(async key=>(await chrome.storage.local.get(key))[key],pending),undefined);
  const read = (scope) => resumed.evaluate(fields=>window.postMessage({type:"COMMERCE_OS_READ_INBOUND_RECEIPT",...fields},location.origin),scope);
  await resumed.evaluate(()=>{window.results=[];});
  await read({draftId,jobId,barcode:"other"});
  await resumed.waitForTimeout(120);assert.deepEqual(await resumed.evaluate(()=>window.results),[]);
  await read({draftId,jobId,barcode});await resumed.waitForFunction(()=>window.results.length===1);
  assert.deepEqual(await resumed.evaluate(()=>window.results),[jobId]);
  assert.ok(calls.every(c=>c.jobId===jobId && c.draftId===draftId && c.action==="finish"));
  assert.equal(externalWrites,0);
  console.log("PASS packaged HF106 MV3 worker, 503 -> window reopen -> stored receipt, scoped replay, zero Shopling writes",temp);
} finally {await ctx.close();}
