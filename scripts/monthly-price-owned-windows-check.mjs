import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { unzipSync,strFromU8 } from "fflate";

const tools = createRequire(path.join(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser","package.json"));
const dir = await mkdtemp(path.join(os.tmpdir(),"shopling-owned-window-"));
for (const [endpoint,version] of [
  ["shopling-stock-state-sync/download-hf107","0.6.67"],
  ["shopling-market-group-canary/v0350/download","0.3.50"],
  ["shopling-a21-price-option-resend/download","0.5.33"],
]) {
  const file=path.join(dir,version+".cjs");
  await tools("esbuild").build({entryPoints:["src/app/api/"+endpoint+"/route.ts"],platform:"node",format:"cjs",bundle:true,outfile:file});
  const response=await createRequire(import.meta.url)(file).GET(new Request("http://localhost/download"));
  assert.equal(response.status,200);
  const files=unzipSync(new Uint8Array(await response.arrayBuffer()));
  const manifest=JSON.parse(strFromU8(files["manifest.json"]));
  assert.equal(manifest.version,version);
  const ext=path.join(dir,version);
  for(const [name,bytes] of Object.entries(files)) {
    const target=path.join(ext,name);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,bytes);
  }
  const ctx=await tools("playwright").chromium.launchPersistentContext(path.join(dir,"profile-"+version),{
    headless:true,channel:"chromium",...(process.env.RECEIPT_EXTENSION_CHROMIUM ? {executablePath:process.env.RECEIPT_EXTENSION_CHROMIUM}:{}),
    args:["--enable-logging","--log-file="+path.join(dir,version+".log"),"--disable-extensions-except="+ext,"--load-extension="+ext,"--host-resolver-rules=MAP * 127.0.0.1"],
  });
  try{
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker",{timeout:15000});
    for(let i=0;i<60 && !await worker.evaluate(()=>!!globalThis.chrome?.runtime?.id).catch(()=>false);i++) await new Promise(r=>setTimeout(r,50));
    assert.equal(await worker.evaluate(()=>chrome.runtime.getManifest().version),version);
    let writes=0;
    await ctx.route("**/*",r=>{
      if(r.request().method()!=="GET"){writes++;return r.abort();}
      return r.fulfill({contentType:"text/html",body:"<!doctype html><html><body>fixture</body></html>"});
    });
    const shop="https://kt.shopling.co.kr";
    async function pageFor(name,path,opener) {
      const page=opener ? (await Promise.all([ctx.waitForEvent("page"),opener.evaluate(()=>{ window.open("about:blank","_blank"); })]))[0] : await ctx.newPage();
      await page.goto(shop+path+"?fixture="+name);
      return page;
    }
    if (version !== "0.6.67") {
      const price = version === "0.5.33";
      const listPath=price ? "/prodlinkage/goods_prod_join_list.phtml" : "/prodlinkage/goods_mallRegLst.phtml";
      const root=await pageFor("root",listPath);
      const popup=await pageFor("popup",price ? "/prodlinkage/goods_mallMdfy_trsmt.phtml" : "/prod_a/prod_rgst_trsmt.phtml",root);
      const result=price ? await pageFor("result","/prod_a/prod_status_trsmt.phtml",popup) : popup;
      // A separate operator tab in the same browser window must survive cleanup.
      const manual=ctx.pages()[0];
      await manual.goto(shop+"/manual");
      const ids=await worker.evaluate(async()=>Object.fromEntries((await chrome.tabs.query({})).filter(t=>t.url?.includes("fixture="))
        .map(t=>[new URL(t.url).searchParams.get("fixture"),t.id])));
      await result.evaluate(()=>document.body.textContent="상품 등록 전송이 완료되었습니다.");
      await worker.evaluate(async({ids,price})=>{
        const root=await chrome.tabs.get(ids.root), popup=await chrome.tabs.get(ids.popup);
        // The production popup creation can also supply ownership via the stored navigation target.
        await chrome.tabs.update(popup.id,{openerTabId:root.id});
        if(price){
          await chrome.tabs.update(ids.result,{openerTabId:popup.id});
          const result=await chrome.tabs.get(ids.result);
          await closeManaged({id:"fixture",mode:"PRICE",status:"SUCCEEDED",workerTabId:root.id,workerWindowId:root.windowId,
            popupTabId:popup.id,popupWindowId:popup.windowId,resultTabId:result.id,confirmedResultUrl:result.url});
        }else{
          const runId="fixture",goodsKey="123456",controlTabId=0;
          await chrome.storage.session.set({[seoCleanupRoot(runId,goodsKey)]:{root:root.id,window:root.windowId,rootUrl:root.url}});
          await scheduleSeoCleanup({runId,controlTabId,controlWindowId:-1},{goodsKey,rootTabId:root.id,rootWindowId:root.windowId,tabIds:[root.id,popup.id]});
        }
      },{ids,price});
      for(let i=0;i<40;i++){
        if(await worker.evaluate(async root=>!await chrome.tabs.get(root).catch(()=>null),ids.root))break;
        await new Promise(r=>setTimeout(r,75));
      }
      const stillOpen=await worker.evaluate(async()=> (await chrome.tabs.query({})).map(t=>t.id));
      assert.deepEqual(Object.values(ids).filter(id=>stillOpen.includes(id)),[],version);
      assert.equal(manual.isClosed(),false);assert.equal(writes,0);
      continue;
    }
    assert.equal(await worker.evaluate(()=>typeof loadActive),"function","stock worker bootstrap must finish");
    const stockCode=strFromU8(files["background-v092.js"]);
    assert.equal(stockCode.split("await stockWindowCleanup.record(").length-1,2);
    assert.ok(strFromU8(files["background-v020.js"]).includes("if (evidence.stockPlanComplete === true) await stockWindowCleanup.record"));
    const root=await pageFor("root","/prodlinkage/goods_prod_join_list.phtml");
    const popup=await pageFor("popup","/prodlinkage/goods_mallMdfy_trsmt.phtml",root);
    await pageFor("result","/prod_a/prod_status_trsmt.phtml",popup);
    await pageFor("manual","/prod_a/prod_status_trsmt.phtml");
    const ids=await worker.evaluate(async()=>Object.fromEntries((await chrome.tabs.query({})).filter(t=>t.url?.includes("fixture="))
      .map(t=>[new URL(t.url).searchParams.get("fixture"),t.id])));
    assert.equal(Object.keys(ids).length,4);
    await worker.evaluate(async ids=>{
      const jobId="isolated-fixture";
      const root=await chrome.tabs.get(ids.root);
      await stockWindowCleanup.record({job:{jobId},a21ExecutionWorkerHf76:{ownerKey:jobId+":"+jobId,
        tabId:ids.root,windowId:root.windowId,ownershipPolicy:"HF76_PREPARED_ACK_FRESH_A21_WORKER"}},
        {acceptedPopupTabId:ids.popup,evidence:{exactOwnerResultTabId:ids.result,originalSubmitReceipt:{
          popupTabId:ids.popup,payloadCount:2,shoplingSubmitInvoked:true,submitConfirmSeen:true,receiptKey:"fixture"}}},true);
    },ids);
    assert.ok(await worker.evaluate(async id=>!!await chrome.tabs.get(id),ids.popup));
    await worker.evaluate(async id=>chrome.scripting.executeScript({target:{tabId:id},func:()=>{
      document.body.textContent="처리중입니다. 상품 상태 변경 전송이 완료되었습니다.";
    }}),ids.result);
    await worker.evaluate(()=>stockWindowCleanup.sweep());
    assert.ok(await worker.evaluate(async id=>!!await chrome.tabs.get(id),ids.result));
    await worker.evaluate(async id=>chrome.scripting.executeScript({target:{tabId:id},func:()=>{
      document.body.textContent="쇼핑몰 상품상태 변경 전송 결과입니다. 총건수:2 성공건수:1 실패건수:1 상품 상태 변경 전송이 완료되었습니다.";
    }}),ids.result);
    for(let i=0;i<40;i++){
      const done=await worker.evaluate(async root=>{
        await stockWindowCleanup.sweep();
        return !await chrome.tabs.get(root).catch(()=>null);
      },ids.root);
      if(done)break;
      await new Promise(r=>setTimeout(r,150));
    }
    const remaining=await worker.evaluate(async()=> (await chrome.tabs.query({})).map(t=>t.id));
    assert.deepEqual([ids.root,ids.popup,ids.result].filter(id=>remaining.includes(id)),[]);
    assert.ok(remaining.includes(ids.manual));assert.equal(writes,0);
  }finally{await ctx.close();}
}
console.log("Three release ZIPs loaded. Original stock result closed after completion; manual tab survived. No external submissions.");
