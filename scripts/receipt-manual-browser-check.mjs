import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import path from "node:path";
import { manualProgress } from "../src/lib/receiptManualFlow.ts";

const tools = createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser","package.json"));
const {build} = tools("esbuild");
const {chromium} = tools("playwright");
const body = await build({stdin:{contents:`import React from 'react';
import {createRoot} from 'react-dom/client';
import {ManualReceiptPanel} from './src/components/china-order-manager/ManualReceiptPanel';
createRoot(document.getElementById('root')).render(<ManualReceiptPanel month="2026-11" draftId="fixture" ready><span>다음 단계 열림</span></ManualReceiptPanel>);`,
  resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,format:"iife",jsx:"automatic",alias:{"@":path.resolve("src")},
  plugins:[{name:"router-fixture",setup(b){b.onResolve({filter:/^next\/navigation$/},()=>({path:"router",namespace:"fixture"}));
    b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:"export const useRouter=()=>({refresh(){}})"}));}}]});
const scope="fixture",events=[{type:"indexed",scope,barcode:"B1",products:[{key:"10001",multi:true},{key:"10002",multi:false}]},
  ...["10001","10002"].map(key=>({type:"saved",scope,barcode:"B1",key}))];
const items=[{goods_key:"10001",state:"VERIFIED",plan:{fingerprint:"v1",targets:[{mallKey:"SMALL_00001"}]}},
  {goods_key:"10002",state:"HELD",fixed_price_codes:["B2"],plan:null}];
const state=()=>({...manualProgress(scope,["B1"],events,items,true),codes:["B1"],priorTransmission:false});
const server=createServer(async(req,res)=>{
  if(req.url.startsWith("/api/")){
    res.setHeader("content-type","application/json");
    if(req.url.startsWith("/api/china-order-manager/manual-transmission")){
      if(req.method==="POST"){
        let raw="";for await(const chunk of req)raw+=chunk;
        const p=JSON.parse(raw);assert.equal(p.action,state().next);assert.equal(p.fingerprint,state().nextHash);
        events.push({type:p.action,fingerprint:p.fingerprint,scope,occurredAt:new Date().toISOString()});
      }
      res.end(JSON.stringify(state()));
    }else res.end(JSON.stringify({ok:true,rows:[]}));
  }else if(req.url==="/app.js"){res.setHeader("content-type","text/javascript");res.end(body.outputFiles[0].text);}
  else {res.setHeader("content-type","text/html;charset=utf-8");res.end('<div id="root"></div><script src="/app.js"></script>');}
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.RECEIPT_QA_CHROME?{executablePath:process.env.RECEIPT_QA_CHROME}:{})});
  const page=await browser.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.goto("http://127.0.0.1:"+server.address().port);
  assert.equal(await page.getByRole("textbox").last().inputValue(),"10001,10002");
  await page.getByRole("button",{name:"상품 판매중 송신 접수 기록",exact:true}).click();
  await page.getByRole("button",{name:"입고 옵션 송신 접수 기록"}).waitFor();
  await page.reload();
  await page.getByRole("button",{name:"입고 옵션 송신 접수 기록"}).waitFor();
  assert.equal(await page.getByRole("textbox").last().inputValue(),"10001");
  for(const name of ["입고 옵션 송신 접수 기록","가격 송신 접수 기록","가격 반영 후 옵션 송신 접수 기록","전송 완료 확인"]){
    await page.getByRole("button",{name,exact:true}).click();
  }
  await page.getByText("다음 단계 열림").waitFor();await page.reload();await page.getByText("다음 단계 열림").waitFor();
  assert.deepEqual(errors,[]);console.log("PASS · real manual receipt panel, parent → option → price → option, durable refresh and completion");
}finally{await browser?.close();server.close();}
