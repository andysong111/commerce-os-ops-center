import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import path from "node:path";
import { planMarketRows, serialCursor } from "../src/lib/receiptSerialFlow.ts";
import { manualProgress } from "../src/lib/receiptManualFlow.ts";
import { MONTHLY_PRICE_EXTENSION_VERSION } from "../src/lib/monthlyPriceContract.ts";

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
  const auditAttempts=[],before=events.length;
  let calls=0;
  await page.route("**/api/china-order-manager/receipt-universe",async route=>{
    const body=route.request().postDataJSON();assert.equal(body.draftId,"fixture");assert.equal(body.month,"2026-11");
    auditAttempts.push(body.attempt);calls++;
    if(calls===1)return route.fulfill({status:409,json:{message:"조회 구간 재확인"}});
    const completed=calls>=3;
    const storefronts=[{mall:"SMALL_00014",id:"1",key:"801010",account:"andy801",code:"42",base:260,onSale:true,reason:"판매단위 미확인"},
      {mall:"SMALL_00012",id:"2",key:"801010",account:"seller",code:"99",reason:"해당 마켓 계정의 판매자 자료 필요"}];
    const marketAccounts=storefronts.map(r=>({mall:r.mall,account:r.account,total:1,sale:Number(r.onSale===true),price:Number(r.base!==undefined),options:0,unknown:Number(r.base===undefined)}));
    return route.fulfill({json:{scope,start:"2000-01-01",end:"2026-12-05",completed:completed?2:1,total:2,scannedGoods:4,exactTotal:1,exactChecked:completed?1:0,marketChecked:2,marketTotal:2,report:completed?{codes:1,products:1,markets:2,links:2,storefronts,marketAccounts,stateIssues:[],issues:[{goodsKey:"801010",barcode:"BZZ1-1",optionId:"100",reason:"가격 후보에서 상품·옵션 누락"}],linkIssues:[]}:null}});
  });
  await page.getByRole("button",{name:"실입고 전체 대조 테스트 (송신 없음)"}).click();
  await page.getByText("조회 구간 재확인").waitFor();await page.reload();
  await page.getByText("상품코드별 확인 내용 1건").click();
  await page.getByText("가격 후보에서 상품·옵션 누락",{exact:true}).waitFor();
  await page.getByRole("rowheader",{name:"쿠팡 · seller"}).waitFor();
  await page.getByText("마켓 상품별 조회 결과 2건").click();
  await page.getByText("구매 가능 · 260원 · 옵션 미확인").waitFor();
  await page.getByText("판매상태 미확인 · 가격 미확인 · 옵션 미확인").waitFor();
  assert.equal(new Set(auditAttempts).size,1);assert.equal(events.length,before);
  console.log("PASS · real stage 6 read-only check resumes same inspection and surfaces an omitted listing without transmission");
  const correctionRegion=page.getByRole("region",{name:"입고차시 수정 대상표"});
  const lookups=[];
  await page.route("**/api/china-order-manager/receipt-universe/corrections?**",async r=>{
    assert.equal(r.request().method(),"GET");
    const query=new URL(r.request().url()).searchParams;
    lookups.push(query.get("q"));
    const link={id:"3251440",key:"112838",mall:"SMALL_00069",account:"everysale999",code:"44068148"};
    const rows=[{link,name:"멀티탭 트레이",group:"도매3",market:"도매꾹",codes:["BDE1-1"],base:9500,target:null,
      parent:"일치",options:"확인 필요",price:"인상 필요",reason:"판매 구성 확인",details:[{barcode:"BDE1-1",optionId:"22988193",name:"블랙/40cm",cost:5057,current:9500,unitPrice:11130,units:null,offer:null,available:true,targetSurcharge:null}]}];
    await r.fulfill({json:{checkedAt:"2026-12-04T22:40:34Z",counts:{"전체":1,"판매중 전환":0,"옵션 수정":0,"가격 인상":1,"가격 인하":0,"확인 필요":1},unlinkedCodes:[],total:1,page:0,size:30,rows}});
  });
  const auditCalls=calls;
  await correctionRegion.getByRole("button",{name:/저장된 대조로/}).click();
  await correctionRegion.getByText(/개당 정책가 11,130원/).waitFor();
  await correctionRegion.getByRole("button",{name:"가격 인상 1"}).click();
  await correctionRegion.getByRole("textbox").fill("112838");
  await correctionRegion.getByRole("button",{name:"검색",exact:true}).click();
  await correctionRegion.getByRole("button",{name:/저장된 대조로/}).waitFor();
  assert.equal(lookups.at(-1),"112838");assert.equal(calls,auditCalls);assert.equal(events.length,before);
  console.log("PASS · saved November correction sheet filters without starting an audit or transmission");
  const preview=page.getByRole("region",{name:"샵플링 송신 전 미리보기"});
  const priceLink={id:"3251441",key:"112839",mall:"SMALL_00069",account:"seller",code:"44068149"};
  const item={link:priceLink,name:"검증 상품",market:"도매꾹",target:1200,base:900,direction:"인상 필요",group:"도매1",stored:{parent:"판매중",reason:"",options:[]}};
  const commands=[];
  await page.exposeFunction("notePreviewCommand",cmd=>commands.push(cmd));
  const previewBridge=(version)=>{
    window.addEventListener("message",e=>{
      const m=e.data;
      if(m?.channel!=="commerce-os-monthly-price-v1" || m.direction!=="request")return;
      window.notePreviewCommand(m.command);
      const observation=m.command==="READ"?{goodsKey:"112839",observedAt:Date.now(),pageUrl:"https://kt.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id=112839",
        rows:[{mallKey:"SMALL_00069",source:"header",sellPrice:1200,consumerPrice:2400,purchasePrice:600}]}:undefined;
      const report=m.command==="SERIAL_POLL"?{state:"DONE",receipt:{token:m.payload.token,popup:21,frame:0,rows:[{id:"3251441",outcome:"success"}]}}:undefined;
      window.postMessage({...m,direction:"response",response:{ok:true,version,observation,report}},location.origin);
    });
  };
  await page.addInitScript(previewBridge,MONTHLY_PRICE_EXTENSION_VERSION);
  await page.evaluate(previewBridge,MONTHLY_PRICE_EXTENSION_VERSION);
  await page.route("**/api/shopling-card-queue",r=>{
    assert.ok(["take","leave"].includes(r.request().postDataJSON().action));
    return r.fulfill({json:{state:"active"}});
  });
  await page.route("**/api/china-order-manager/receipt-universe/preview?**",r=>{
    assert.equal(r.request().method(),"GET");
    return r.fulfill({json:{revision:"a".repeat(64),pending:1,total:3,page:0,pages:1,rows:[item,{...item,link:{...priceLink,id:"3251442",account:"another"}},
      {...item,link:{...priceLink,id:"3251443",key:"112840"},stored:{reason:"마켓 상품번호·계정 연동 변경",parent:"미확인",options:[]}}]}});
  });
  await preview.getByRole("button",{name:"송신 전 미리보기 (송신 없음)"}).click();
  await preview.getByText(/조회 종료 · 3\/3/).waitFor();
  await preview.getByText("원장 일치 2건").click();
  await preview.getByText(/샵플링 저장가 1,200원/).first().waitFor();
  await preview.getByText("확인 필요 1건").waitFor();
  assert.deepEqual(commands,["PING","READ"]);assert.equal(calls,auditCalls);assert.equal(events.length,before);
  console.log("PASS · saved-price preview reads one popup per goods, holds changed links and never submits");
  let correction=null;
  let markPermit;
  const permitPersisted=new Promise(resolve=>{markPermit=resolve;});
  const actualActions=[];
  const exId="11111111-1111-4111-8111-111111111112",token="c".repeat(64);
  await page.route("**/api/shopling-card-queue",r=>r.fulfill({json:{state:"active"}}));
  await page.route("**/api/china-order-manager/receipt-universe/execute**",r=>{
    if(r.request().method()==="POST"){
      const b=r.request().postDataJSON();actualActions.push(b.action);assert.ok(b.ticket.id && b.ticket.secret);
      if(b.action==="start"){
        assert.deepEqual(b.ids,["3251441","3251442"]);
        correction={id:exId,index:0,total:2,version:0,phase:"inspect",done:false,key:priceLink.key,market:"도매꾹",outcomes:[]};
      }else{
        assert.equal(b.version,correction.version);
        correction.version++;
        if(b.action==="inspect"){assert.ok(b.observation);correction.phase=correction.index?"market":"send";correction.batch={token,stage:"price"};}
        if(b.action==="permit"){assert.equal(b.token,token);assert.ok(b.observation);correction.owner=b.owner;markPermit();return r.abort("failed");}
        if(b.action==="receipt"){assert.equal(b.owner,correction.owner);assert.equal(b.receipt.popup,21);correction.phase="market";}
        if(b.action==="market"){const i=correction.index++;correction.outcomes.push({id:String(3251441+i),key:priceLink.key,market:"도매꾹",account:"seller",result:"반영 확인",reason:"실판매가 일치",receipts:i?[]:[{token}]});correction.phase="inspect";correction.done=correction.index===2;}
      }
    }
    return r.fulfill({json:{job:correction}});
  });
  const execution=page.getByRole("region",{name:"확정 정책가 실제 송신"});
  await execution.getByRole("button",{name:"확정 정책가 원장 수정·실제 송신"}).click();
  await Promise.race([permitPersisted,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error("실제 송신 버튼의 원래 허가 기록 누락")),30000);t.unref();})]);
  await page.reload();
  await execution.getByText(/처리 2\/2개 연동 · 반영 확인 2/).waitFor();
  assert.deepEqual(actualActions,["start","inspect","permit","receipt","market","inspect","market"]);
  assert.equal(commands.filter(c=>c==="SERIAL_POLL").length,1);
  assert.equal(commands.filter(c=>c==="SERIAL_INIT").length,1);
  console.log("PASS · one explicit click includes stored matches; refresh after lost permit response resumes the original popup and verifies market without duplicate submission");
  // A completed parent can expose a separately authorized, price-only follow-up.
  const sharedReason = "저장가를 공유하는 다른 마켓 계정의 정책가 확인 필요";
  correction.outcomes[0] = {...correction.outcomes[0], result:"확인 필요", reason:sharedReason, receipts:[]};
  const followActions=[];
  let follow=null;
  await page.route("**/api/china-order-manager/receipt-universe/execute**", async route=>{
    const req=route.request(), params=new URL(req.url()).searchParams;
    const b=req.method()==="POST"?req.postDataJSON():null;
    if((b?.mode ?? params.get("mode"))!=="held") return route.fallback();
    if(params.get("plan")==="1") return route.fulfill({json:{draftId:"fixture",month:"2026-11",revision:"b".repeat(64),ids:["3251441"],held:[{key:"other",reason:sharedReason}]}});
    if(b){
      followActions.push(b.action);
      if(b.action==="start") {
        assert.deepEqual(b.ids,["3251441"]);
        follow={id:"11111111-1111-4111-8111-111111111117",index:0,total:1,version:0,phase:"inspect",done:false,key:priceLink.key,market:"도매꾹",outcomes:[]};
      }else if(b.action==="inspect"){follow.phase="market";follow.version++;}
      else if(b.action==="market"){
        follow.done=true;follow.index=1;follow.outcomes=[{...correction.outcomes[0],result:"반영 확인",reason:"실판매가 일치"}];
      }else throw Error("unexpected follow-up transmission");
    }
    return route.fulfill({json:{job:follow}});
  });
  await page.reload();
  const followButton=page.getByRole("button",{name:"보류 계정 대조 후 확정 가격 수정·송신"});
  await followButton.waitFor();
  assert.deepEqual(followActions,[]);
  await followButton.click();
  await page.getByRole("region",{name:"송신 전 보류 가격 복구"}).getByText(/처리 1\/1개 연동 · 반영 확인 1/).waitFor();
  assert.deepEqual(followActions,["start","inspect","market"]);
  assert.equal(correction.outcomes[0].result,"확인 필요");
  console.log("PASS · separate operator click uses held identities only and keeps prior market receipts");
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
  // Drive the real step-6 button against isolated queue, API and extension transports.
  const auto=await browser.newPage(), actions=[],plans=new Map(),logs=[];
  let enabled=false,permit=null;
  const autoState=()=>{
    const p=manualProgress(scope,["B1"],events.filter(e=>["indexed","saved"].includes(e.type)).concat(logs),items,true);
    const plan=plans.get(p.next);
    return {...p,codes:["B1"],priorTransmission:false,serialActive:enabled,serial:plan?{...serialCursor(plan,logs),total:plan.rows.length,fingerprint:plan.fingerprint}:null};
  };
  await auto.route("**/api/shopling-card-queue",r=>r.fulfill({json:{state:"active"}}));
  await auto.route("**/api/china-order-manager/manual-transmission**",async r=>{
    const v=autoState(),b=r.request().postDataJSON() || {};
    if(b.action==="serialStart")enabled=true;
    if(b.action==="serialPlan")plans.set(v.next,planMarketRows(v.next,v.nextHash,v.next==="parent"?[{keys:v.stock.keys,malls:[]}]:v.next==="options"?[{keys:v.stock.optionKeys,malls:[]}]:v.prices.groups,b.rows));
    if(b.action==="serialPermit")permit=v.serial.batch;
    if(b.action==="serialResult")logs.push({type:"serialResult",token:b.token,receipt:b.receipt,scope});
    if(b.action==="serialAdvance"){
      assert.equal(v.serial.batch,null);actions.push(v.next);
      logs.push({scope,type:v.next,fingerprint:v.nextHash,occurredAt:new Date().toISOString()});
    }
    return r.fulfill({json:r.request().method()==="GET"?v:{ok:true}});
  });
  await auto.exposeFunction("serialFixtureReply",({command,payload})=>{
    if(command==="PING")return {ok:true,version:"0.5.30"};
    if(command==="SERIAL_SCAN")return {ok:true,report:{rows:payload.ids.map(key=>({key,id:"3"+key,mall:"옥션"}))}};
    if(command==="SERIAL_INIT")return {ok:true,report:{state:"READY"}};
    if(command==="SERIAL_POLL")return {ok:true,report:{state:"DONE",receipt:{token:permit.token,popup:16,frame:0,rows:permit.rows.map(r=>({id:r.id,outcome:"success"}))}}};
    throw Error("unexpected "+command);
  });
  await auto.addInitScript(()=>window.addEventListener("message",async e=>{
    const m=e.data;if(m?.channel!=="commerce-os-monthly-price-v1" || m.direction!=="request")return;
    window.postMessage({...m,direction:"response",response:await window.serialFixtureReply(m)},location.origin);
  }));
  await auto.goto("http://127.0.0.1:"+server.address().port);
  await auto.getByRole("button",{name:"200건씩 순차 자동 송신"}).click();
  await auto.getByRole("button",{name:"전송 완료 확인",exact:true}).waitFor();
  assert.deepEqual(actions,["parent","options","price","pricedOptions"]);
  console.log("PASS · one step-6 click recorded four stages and preserved operator completion");

}finally{await browser?.close();server.close();}
