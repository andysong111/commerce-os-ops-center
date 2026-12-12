import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import path from "node:path";
const require=createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser","package.json"));
const {build}=require("esbuild"),{chromium}=require("playwright");
const bundle=await build({stdin:{contents:`import React from "react";import{createRoot}from"react-dom/client";import{ReceiptOrderPriorityPanel}from"./src/components/china-order-manager/ReceiptOrderPriorityPanel";createRoot(document.querySelector("main")).render(<ReceiptOrderPriorityPanel draftId="fixture" month="2026-11" locked={false} showReady={()=>{}}/>);`,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,platform:"browser",jsx:"automatic",alias:{"@":path.resolve("src")}});
const server=createServer((req,res)=>{res.setHeader("content-type",req.url==="/ui.js"?"application/javascript":"text/html; charset=utf-8");res.end(req.url==="/ui.js"?bundle.outputFiles[0].text:'<main></main><script src="/ui.js"></script>');});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE?{executablePath:process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE}:{})});
  const page=await browser.newPage();const requests=[];
  await page.route("**/api/**",async route=>{
    requests.push(route.request().postDataJSON().action);
    const result={start:"2026-11-13",end:"2026-12-12",recent:1,risk:0,ready:0,replacements:[],rows:[{id:"1",goods:"116337",name:"토끼브로치",model:"AAA092",item:"a",photo:"",market:"오너클랜",mallKey:"SMALL_00107",code:"a",account:"test",orders:26,shipped:26,pickLines:16,barcodes:["BBA2-3"],kind:"정책 확인",options:["라이트브라운"],confirmed:["라이트브라운 BBA2-3 × 1"]}]};
    await route.fulfill({json:result});
  });
  const origin="https://commerce-os-ops-center.vercel.app";
  for(const resource of ["/","/ui.js"]) await page.route(origin+resource,async route=>{
    const response=await fetch("http://127.0.0.1:"+server.address().port+resource);
    await route.fulfill({contentType:response.headers.get("content-type"),body:await response.text()});
  });
  await page.goto(origin);
  await page.getByRole("button",{name:"최근 주문·손실 위험 우선 대조 (송신 없음)"}).click();
  await page.getByText("저장된 구성 · 라이트브라운 BBA2-3 × 1").waitFor();
  assert.equal(await page.getByRole("button",{name:/실제 송신/}).count(),0);
  const openReview=page.getByRole("button",{name:"60일 무주문 판매글 대조·정리 열기 (송신 없음)"});
  const receipt=new Promise(resolve=>page.context().route("http://127.0.0.1:18653/review/60",async route=>{
    const request=route.request();
    resolve({origin:(await request.allHeaders()).origin,method:request.method(),scope:JSON.parse(new URLSearchParams(request.postData()).get("scope"))});
    await route.fulfill({contentType:"text/html",body:"<p>Local preview fixture</p>"});
  }));
  await openReview.click();
  const manifest=await receipt;
  assert.equal(manifest.origin,origin);
  assert.equal(manifest.method,"POST");
  assert.deepEqual(manifest.scope.replacements,[]);
  assert.deepEqual(manifest.scope.rows,[{id:"1",key:"116337",mall:"SMALL_00107",account:"test",code:"a"}]);
  assert.deepEqual(requests,["orderPriority"]);
  console.log("Receipt priority button verified in Chromium");
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
