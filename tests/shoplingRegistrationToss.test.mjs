import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {unzipSync,strFromU8} from "fflate";
import {GET as seo} from "../src/app/api/shopling-market-group-canary/v0351/download/route.ts";
import {GET as launch} from "../src/app/api/shopling-account-title-bridge/download/route.ts";
import {retailQueue,retailReady} from "../src/lib/shoplingRegistrationToss.ts";
import {planTossOptions,prepareTossOptions,processRetailQueue} from "../local-agent/src/shopling-toss.mjs";
import {processLeasedUpload} from "../local-agent/src/shopling-toss-a4.mjs";
import {registrationGuardSource,retailWorkerSource} from "../src/lib/shoplingRegistrationCoverage.ts";
import {getMarketsForProductGroup} from "../src/lib/productGroupMarketRegistry.ts";

function sample(n=1){
  const channels=["wholesale1","wholesale2","wholesale3","wholesale4","retail1","retail2"].map((key,i)=>({
    key,ptnGoodsCd:"sku"+"abcdef"[i],options:["노란색","파란색","검은색","빨간색"].map((saleOption,j)=>({
      saleOption,barcode:"BXX9-"+(j+1),optionName:"옵션",optionBarcodeNo:"01234567890"+j,
      additionalAmountKrw:j*500,stockStatus:j===3?"SOLD_OUT":"ON_SALE",
      dispatchParts:[{barcode:"BXX9-"+(j+1),quantity:3}]
    }))
  }));
  const rows=channels.map(({key},i)=>{
    const code=(i<4?"DM"+(i+1):"SM"+(i-3))+"_sku";
    return {channel_key:key,goods_key:"10000"+i,status:"success",ptn_goods_cd:code,readback_ptn_goods_cd:code,readback_verified:true};
  });
  const payload={launchItemId:"item",category:"카테고리",channels};
  const build=()=>retailQueue(payload,rows,"success","item","job");
  const queue=build(),plan=queue.plans[n-1];
  const task={launchItemId:"item",goodsKey:plan.goodsKey,ptnGoodsCd:plan.partner,profile:plan.profile,
    productGroupKey:plan.group,searchCode:"SM"+n};
  const job={id:"job",launch_item_id:"item",status:"success",result:{status:"success",toss_options:queue}};
  const first={session:"safe",readId:"first",goodsKey:plan.goodsKey,partner:plan.partner,group:plan.group,
    category:plan.category,tossCategory:"test-category",mall:plan.mall,allStatuses:true,complete:true,
    skus:plan.options.map((s,i)=>({...s,code:String(i+100)})),
    coupang:{mall:"SMALL_00012",complete:true,saved:false,links:[]},toss:{complete:true,saved:false,links:[]},
    fields:[{kind:"one",group:"A",name:"색상"},{kind:"one",group:"A",name:"색상/디자인"},{kind:"optional",name:"모델"}]};
  // Independent expected values are tied to option codes, not the UI row order.
  const links=["노란색","파란색","검은색","빨간색"].map((s,i)=>({code:String(i+100),values:{색상:s}})).reverse();
  const fields=[{name:"색상",unit:"",values:["노란색","파란색","검은색","빨간색"]}];
  const draft={opener:"first",session:"safe",goodsKey:plan.goodsKey,complete:true,category:"test-category",mall:plan.mall,links,fields};
  const fresh=structuredClone({...first,readId:"new",toss:{...draft,saved:true}});
  const log=[];
  const a4={canSave:true,openProduct:async()=>first,combineToss:async(_,actual)=>{assert.deepEqual(actual,fields);return draft;},
    savePopup:async()=>{log.push("popup");return true;},saveProduct:()=>assert.fail("parent save forbidden"),
    reopenProduct:async()=>{log.push("reopen");return fresh;}};
  const run=()=>prepareTossOptions(plan,a4,async stage=>{log.push(stage);return true;});
  return {payload,rows,build,plan,task,job,first,draft,fresh,a4,log,run};
}

for(const n of [1,2]){
  test("retail "+n+" only builds separate Toss plans after six independent product reads",async()=>{
    const {payload,rows,build,plan,task,job,first,draft,run,log}=sample(n);
    const before=structuredClone({payload,rows,first});
    assert.deepEqual(build().plans.map(p=>p.group),["retail1","retail2"]);
    assert.equal(retailReady(job,task),false);
    const output=await run();
    assert.equal(output.state,"verified");
    assert.deepEqual(log,["saving","popup","reopen"]);
    assert.deepEqual({payload,rows,first},before);
    assert.deepEqual(planTossOptions(plan,first).links,draft.links.toReversed());
    Object.assign(plan,output);
    assert.ok(retailReady(job,task));
    for(const key of ["launchItemId","goodsKey","ptnGoodsCd","productGroupKey","profile"])
      assert.equal(retailReady(job,{...task,[key]:"wrong"}),false);
    plan.proof.checkedAt-=901000;
    assert.equal(retailReady(job,task),false);
  });
  test("retail "+n+" IDs and option identity are not interchangeable",()=>{
    const {rows,payload,build}=sample(n);
    for(const [target,key,bad] of [[rows[4],"readback_verified",false],[rows[5],"readback_ptn_goods_cd","SM1_sku"],
      [rows[5],"goods_key",rows[4].goods_key],[rows[1],"status","failed"],[payload.channels[4],"ptnGoodsCd","wrong"],
      [payload.channels[4].options[0],"optionBarcodeNo","BXX9-1"],[payload.channels[5].options[0],"saleOption","x,y"]]){
      const prev=target[key];target[key]=bad;
      assert.equal(build().state,"hold",key);target[key]=prev;
    }
  });
}

for(const [name,mutate] of Object.entries({
  "wrong group":s=>s.first.group="wholesale1", "partial list":s=>s.first.allStatuses=false,
  "unknown Coupang":s=>delete s.first.coupang, "hidden saved Coupang":s=>s.first.coupang.saved=true,
  "different Coupang values":s=>s.first.coupang={...s.first.coupang,saved:true,links:s.draft.links},
  "existing Toss override":s=>s.first.toss={...s.draft,saved:true,links:[]},
  "missing quantity":s=>s.first.fields.push({kind:"required",name:"수량",unit:"개"}),
  "unknown requirement":s=>s.first.fields[0].kind="not_known",
  "ambiguous category":s=>s.first.fields.push(s.first.fields[0]),
  "wrong value":s=>s.first.fields[0].allowed=["블랙"],
  "more than three axes":s=>{s.plan.tossFacts={A:"1",B:"2",C:"3"};for(const name of ["A","B","C"])s.first.fields.push({kind:"required",name});},
  "missing code":s=>s.first.skus[0].code="","price":s=>s.first.skus[1].extra++,
  "wrong barcode":s=>s.first.skus[1].barcode=s.first.skus[1].location,
  "stock":s=>s.first.skus.at(-1).stock="ON_SALE",
  "unlinked":s=>s.draft.links.pop(),"phantom":s=>s.draft.links.push(s.draft.links[0]),
  "wrong mapping":s=>s.draft.links[0].code=s.draft.links[1].code,
  "foreign popup":s=>s.draft.opener="new","other account":s=>s.draft.session="other",
  "Coupang popup":s=>s.draft.mall="SMALL_00012",
  "ambiguous save on resume":s=>s.plan.state="saving",
})){
  test("before save hold: "+name,async()=>{
    const s=sample();mutate(s);
    assert.notEqual((await s.run()).state,"verified");
    assert.deepEqual(s.log,[]);
  });
}
test("nonempty equivalent Coupang remains unchanged, existing correct Toss never saved twice",async()=>{
  const s=sample();
  s.first.coupang.saved=true;
  s.first.coupang.links=s.first.skus.map(k=>({code:k.code,values:{옵션:k.detail}}));
  s.fresh.coupang=structuredClone(s.first.coupang);
  s.first.toss=structuredClone(s.fresh.toss);
  assert.equal((await s.run()).state,"verified");
  assert.deepEqual(s.log,["reopen"]);
});
test("only verified constants are combined without inventing SKU pairs",()=>{
  const {plan,first}=sample();
  first.fields.push({kind:"required",name:"수량",unit:"개"},{kind:"required",name:"적용모델"});
  plan.tossFacts={수량:"2",적용모델:"모델A"};plan.units={수량:"개"};
  const result=planTossOptions(plan,first);
  assert.equal(result.links.length,4);
  assert.deepEqual(result.links[0],{code:"100",values:{색상:"노란색",수량:"2",적용모델:"모델A"}});
  plan.units.수량="박스";
  assert.throws(()=>planTossOptions(plan,first),/invalid_value/);
});
for(const [name,mutate] of Object.entries({
  popup:s=>s.a4.savePopup=async()=>false,
  stale:s=>s.fresh.readId="first", duplicate:s=>s.fresh.toss.links[1]=s.fresh.toss.links[0],
  category:s=>s.fresh.tossCategory="other", common:s=>s.fresh.skus[1].location="other",
  coupang:s=>s.fresh.coupang.saved=true, session:s=>s.fresh.session="other"
})){
  test("no resend after uncertain "+name,async()=>{
    const s=sample();mutate(s);
    const res=await s.run();
    assert.equal(res.state,"verify");
    s.plan.state=res.state;
    const before=[...s.log];await s.run();
    assert.deepEqual(s.log,before);
  });
}
test("retail 2 verifies all five accounts including Coupang and Toss without inheriting SSG",async()=>{
  const ctx={crypto,TextEncoder};
  vm.runInNewContext(await registrationGuardSource(),ctx);
  const guard=ctx.shoplingRegistrationCoverage;
  const boxes=getMarketsForProductGroup("소매2").map(m=>{
    const tr={cells:[{textContent:m.marketName},{textContent:m.accountIdLabel}],innerHTML:m.mallKey};
    return {type:"checkbox",isConnected:true,checked:true,closest:()=>tr};
  });
  const {task}=sample(2);
  assert.equal((await guard.choose(task,boxes,false)).selectedCount,5);
  assert.equal(await guard.choose(task,boxes.slice(1),false),null);
  assert.equal(await guard.choose(task,[...boxes,{...boxes[0]}],false),null);
});
test("both installable bundles use the same read-only preflight and check again after lock",async()=>{
  const code=await retailWorkerSource();
  for (const [route,bg,script] of [[seo,"background-root.mjs","content-group-canary.mjs"],
    [launch,"background-shopling-root.js","content-shopling-pipeline.js"]]) {
    const files=unzipSync(new Uint8Array(await (await route()).arrayBuffer()));
    assert.ok(strFromU8(files[bg]).includes(code));
    const text=strFromU8(files[script]);
    assert.ok(text.indexOf("await globalThis.shoplingRegistrationCoverage.retailOptions(")>0);
    assert.match(text,/if \(!retailReady\(\)\)[\s\S]{1,230}(?:clickElement|click)\(sendButton\)/);
  }
});
test("background rejects unrelated frames, rejects network failure and transmits no product data to a marketplace",async()=>{
  let fn;const requests=[];
  vm.runInNewContext(await retailWorkerSource(),{AbortSignal,chrome:{runtime:{id:"id",onMessage:{addListener:f=>fn=f}}},
    fetch:async (url,init)=>{requests.push({url,init});throw Error("offline");}});
  const send=sender=>new Promise(reply=>fn({type:"commerce-os-retail-options-ready",...sample().task},sender,reply));
  const sender={id:"id",tab:{id:1},frameId:0,url:"https://kt.shopling.co.kr/prodlinkage/goods_mallReg_preProdChoice.phtml"};
  for(const other of [{...sender,id:"other"},{...sender,frameId:1},{...sender,url:sender.url+".wrong"}])
    assert.equal((await send(other)).ready,false);
  assert.equal(requests.length,0);
  assert.equal((await send(sender)).ready,false);
  assert.equal(requests.length,1);
  assert.equal(new URL(requests[0].url).hostname,"commerce-os-ops-center.vercel.app");
  assert.equal(JSON.parse(requests[0].init.body).action,"retail-options-ready");
});

function queueFixture(){
  const config={supabaseUploadEnabled:true,retailOptionsOwnerId:"00000000-0000-4000-8000-000000000000",
    supabaseSecretKey:"offline-test",supabaseUrl:"https://fixture.supabase.co"};
  const s=sample(),row={...s.job,owner_id:config.retailOptionsOwnerId,updated_at:"2026-01-01T00:00:00.000Z"};
  row.result.originalReceipt="retain";
  const writes=[],request=async (url,init)=>{
    assert.equal(url.origin,config.supabaseUrl);
    assert.equal(url.pathname,"/rest/v1/product_launch_upload_jobs");
    const q=url.searchParams;
    assert.equal(q.get("owner_id"),"eq."+row.owner_id);
    const respond=a=>({ok:true,json:async()=>structuredClone(a)});
    if(init.method==="GET"){
      if(q.get("select")==="id")return respond([{id:row.id}]);
      return respond(["pending","verify","working"].includes(row.result.toss_options.state)?[row]:[]);
    }
    assert.equal(init.method,"PATCH");
    assert.equal(q.get("status"),"eq.success");
    assert.equal(q.get("id"),"eq."+row.id);
    if(q.get("updated_at")!=="eq."+row.updated_at)return respond([]);
    const patch=JSON.parse(init.body);
    assert.deepEqual(Object.keys(patch).sort(),["result","updated_at"]);
    assert.equal(patch.result.originalReceipt,"retain");
    Object.assign(row,patch);
    writes.push(row.result.toss_options.state);
    return respond([row]);
  };
  return {...s,config,row,writes,request};
}
test("registration result -> separate retail queue -> independent A4 proofs -> A18 eligibility, one product per pass",async()=>{
  const a=queueFixture(),b=sample(2);
  assert.equal(await processRetailQueue(a.config,a.a4,a.request),"verified");
  assert.equal(retailReady(a.row,a.task),true);
  assert.equal(retailReady(a.row,b.task),false);
  assert.equal(await processRetailQueue(a.config,b.a4,a.request),"verified");
  assert.equal(retailReady(a.row,b.task),true);
  assert.equal(await processRetailQueue(a.config,b.a4,a.request),undefined);
  assert.deepEqual(a.writes,["working","working","pending","working","working","verified"]);
  for(const s of [a,b])assert.deepEqual(s.log,["popup","reopen"]);
});
test("an uncertain popup response is reconciled without another save before retail 2",async()=>{
  const a=queueFixture();
  a.a4.savePopup=async()=>{a.log.push("unknown");return false;};
  assert.equal(await processRetailQueue(a.config,a.a4,a.request),"verify");
  assert.equal(retailReady(a.row,a.task),false);
  a.first.toss=structuredClone(a.fresh.toss);
  assert.equal(await processRetailQueue(a.config,a.a4,a.request),"verified");
  assert.deepEqual(a.log,["unknown","reopen"]);
});
test("lost claim, superseded upload and missing adapter cannot save",async()=>{
  const a=queueFixture();
  await processRetailQueue(a.config,null,()=>assert.fail("no adapter"));
  await assert.rejects(processRetailQueue(a.config,a.a4,(url,init)=>
    init.method==="PATCH"?{ok:true,json:async()=>[]}:a.request(url,init)),/queue_changed/);
  assert.equal(await processRetailQueue(a.config,a.a4,(url,init)=>
    url.searchParams.get("select")==="id"?{ok:true,json:async()=>[{id:"new"}]}:a.request(url,init)),"superseded");
  assert.deepEqual(a.log,[]);
});
test("real A4 order for quantity and color, no assumed one or picking-count inference",()=>{
  const s=sample(),c=s.payload.channels[4];
  s.first.fields=[{kind:"required",name:"수량",unit:"개"},{kind:"optional",name:"색상"}];
  const make=()=>planTossOptions(s.build().plans[0],s.first);
  for(const name of ["제품","제품 2개+1개","제품 3개 2팩","제품 1+1","제품 2개 세트","제품 3개 추가"]){
    s.payload.modelName=c.productName=name;
    assert.throws(make,/missing_or_invalid_value/);
  }
  s.payload.modelName="제품 3개";c.productName="제품 1개";
  assert.throws(make,/missing_or_invalid_value/);
  c.productName="제품 3개 소매1";
  assert.deepEqual(make().fields.map(f=>f.name),["수량","색상"]);
  assert.deepEqual(make().links.map(l=>l.values.수량),["3","3","3","3"]);
  c.options[0].dispatchParts[0].quantity=2;
  assert.throws(make,/missing_or_invalid_value/);
});
test("never consume production work with a read-only lease or non-dedicated identity",async()=>{
  const a=queueFixture();
  for (const lease of [{account:"dedicated",dedicated:true},{account:"personal",dedicated:false,verify:async()=>true,
    mallOptionCapability:{reserve:()=>true,receipt:()=>true}}])
    assert.equal(await processLeasedUpload(a.config,lease,()=>assert.fail("no job")),"save_unverified");
  a.a4.canSave=false;
  assert.equal((await a.run()).reason,"save_unverified");
  assert.deepEqual(a.log,[]);
});
test("a crash after claiming never results in another save",async()=>{
  const a=queueFixture(),queue=a.row.result.toss_options;
  queue.state="working";queue.activeAttempt=a.plan.attempt="test";
  a.plan.state="saving";
  a.row.updated_at=new Date().toISOString();
  assert.equal(await processRetailQueue(a.config,a.a4,a.request),"working");
  a.row.updated_at=new Date(Date.now()-310000).toISOString();
  assert.equal(await processRetailQueue(a.config,a.a4,a.request),"hold");
  assert.deepEqual(a.log,[]);
  assert.equal(retailReady(a.row,a.task),false);
});

test("actual persisted quantity format is canonical and no unrelated form field can travel", async()=>{
  const {samePost,expectedForm}=await import("../local-agent/src/shopling-toss-receipt.mjs");
  const {first,plan}=sample();
  plan.tossFacts={수량:"1"};plan.units={수량:"개"};
  first.fields.unshift({kind:"required",name:"수량",unit:"개"});
  const d=planTossOptions(plan,first);
  const form=expectedForm({goodsKey:plan.goodsKey,standard:"1,2"},d);
  assert.deepEqual(form.slice(5,8),[["sv_title","수량,색상"],["sv_value[]","1개,노란색"],["sv_opt_id[]","100"]]);
  const body=new URLSearchParams(form).toString();
  assert.equal(samePost(body,form),true);
  for(const bad of [body+"&sale_price=0",body.replace("SMALL_00194","SMALL_00012"),body.replace("=100&","=999&"),
    body+"&prod_id="+plan.goodsKey,body.slice(0,-1),body.replace("1%EA","%XX")])
    assert.equal(samePost(bad,form),false);
});
test("the authenticated PC can only authorize a claim once, and cannot change the job identity", async()=>{
  const {retailStep}=await import("../local-agent/src/shopling-toss-store.mjs");
  const a=queueFixture();
  const step=input=>retailStep(a.config,input,a.request);
  assert.deepEqual(await step({op:"pending"}),{pending:true});
  assert.deepEqual(a.writes,[]);
  const claimed=await step({op:"claim"});
  const {jobId,attempt,group,goodsKey}=claimed.plan;
  const scope={jobId,attempt,group,goodsKey};
  await assert.rejects(step({op:"authorize",...scope,goodsKey:"999999"}),/wrong_product/);
  await assert.rejects(step({op:"authorize",...scope,group:"retail2"}),/wrong_product/);
  assert.deepEqual(await step({op:"authorize",...scope}),{authorized:true});
  await assert.rejects(step({op:"authorize",...scope}),/stale_authorization/);
  await assert.rejects(step({op:"finish",...scope,result:{state:"verified",proof:{}}}),/unbound_proof/);
  assert.deepEqual(await step({op:"finish",...scope,result:{state:"verify",reason:"unconfirmed"}}),{state:"verify"});
  assert.equal(retailReady(a.row,a.task),false);
});
test("established mobile channel never opens a browser for disabled, empty or foreign work",async()=>{
  const {pollRetailOptions}=await import("../local-agent/mobile-work-center/retail-options.mjs");
  const config={endpoint:"https://commerce-os-ops-center.vercel.app/api/mobile-work-center",agentToken:"fixture",allowBusiness:true};
  const calls=[];
  const request=async(url,opt)=>{
    calls.push(JSON.parse(opt.body).op);
    assert.equal(new URL(url).pathname,"/api/mobile-work-center/retail-options");
    assert.equal(opt.headers.Authorization,"Bearer fixture");
    return {ok:true,json:async()=>({pending:false})};
  };
  const launch=()=>assert.fail("no launch expected");
  await pollRetailOptions({...config,allowBusiness:false},request,launch);
  await pollRetailOptions({...config,endpoint:"https://fixture.invalid"},request,launch);
  assert.deepEqual(calls,[]);
  await pollRetailOptions(config,request,launch);
  assert.deepEqual(calls,["pending"]);
  const a=queueFixture();
  const {retailStep}=await import("../local-agent/src/shopling-toss-store.mjs");
  const {runRetailPlan}=await import("../local-agent/src/shopling-toss.mjs");
  const res=await pollRetailOptions(config,async(_url,opt)=>({ok:true,json:()=>retailStep(a.config,JSON.parse(opt.body),a.request)}),
    step=>runRetailPlan(step,a.a4));
  assert.equal(res,"verified");
  assert.equal(retailReady(a.row,a.task),true);
  assert.deepEqual(a.log,["popup","reopen"]);
});

test("a later claimed SEO item renews stale proof only by reopening both mall views, with no save",async()=>{
  const a=queueFixture(),b=sample(2);
  for(const s of [a,b])assert.equal(await processRetailQueue(a.config,s.a4,a.request),"verified");
  a.plan=a.row.result.toss_options.plans[0];
  a.plan.proof.checkedAt-=1000000;
  assert.equal(retailReady(a.row,a.task),false);
  a.first.toss=structuredClone(a.fresh.toss);
  a.log.length=0;
  const claimed={launch_item_id:"item",goods_key:a.plan.goodsKey,owner_id:a.row.owner_id,
    product_group_key:"retail1",ptn_goods_cd:a.plan.partner};
  const req=async(url,init)=>{
    if(url.pathname.endsWith("pipeline_ledger")){
      assert.equal(init.method,"GET");assert.equal(url.searchParams.get("submit_armed_at"),"is.null");
      assert.equal(url.searchParams.get("status"),"eq.claimed");
      return {ok:true,json:async()=>[claimed]};
    }
    if(init.method==="GET" && url.searchParams.has("launch_item_id") && url.searchParams.get("select")!=="id")
      return {ok:true,json:async()=>[structuredClone(a.row)]};
    return a.request(url,init);
  };
  assert.equal(await processRetailQueue({...a.config,retailOptionsRefresh:true},a.a4,req),"verified");
  assert.equal(retailReady(a.row,a.task),true);
  assert.deepEqual(a.log,["reopen"]);
});
