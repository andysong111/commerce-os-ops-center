import assert from "node:assert/strict";
import test from "node:test";
import { loadPurchaseCycleModule as load } from "./helpers/purchaseCycleHarness.mjs";
import * as catalog from "../src/lib/partnerCatalog.ts";
import * as core from "../src/lib/partnerCatalogBuild.ts";
import * as verify from "../src/lib/partnerCatalogVerify.ts";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "../src/lib/productGroupMarketRegistry.ts";
import { marketProductUrl } from "../src/lib/receiptUniverseMarketOffer.ts";
import * as identity from "../src/lib/opsLoginBypass.ts";
import * as accountLib from "../src/lib/partnerCatalogAccounts.ts";
import * as site from "../src/lib/partnerSite.ts";
import { createHmac,createHash,randomBytes,randomUUID } from "node:crypto";

// The route and the full state machine run here. No market, credentials or customer rows are used.
function harness() {
  const memory = {partner_catalog_members:[],partner_catalog_handoffs:[],partner_catalog_state:[],partner_catalog_documents:[],partner_catalog_access:[],
    ops_dispatch_tasks:[{task_key:"partner-catalog-refresh",enabled:false}]};
  const owner=randomUUID();
  const source={user:owner,bypass:false,hold:false,price:3900,missing:false,wrongPage:false,storePrice:3800,reads:[]};
  const account=PRODUCT_GROUP_MARKET_REGISTRY.find(r=>r.mallKey===core.cafe).accountIdLabel;
  class Query {
    constructor(table){this.rows=memory[table];this.match=[]}
    select(){return this}
    order(){return this}
    range(){return this}
    eq(k,v){this.match.push(row=>row[k]===v);return this}
    lt(k,v){this.match.push(row=>row[k]<v);return this}
    gt(k,v){this.match.push(row=>row[k]>v);return this}
    is(k,v){return this.eq(k,v)}
    update(v){this.change=v;return this}
    delete(){this.remove=true;return this}
    upsert(v,{ignoreDuplicates}) {
      const row=this.rows.find(i=>i.owner_id===v.owner_id && (!v.email || i.email===v.email));
      if (!row) return this.insert(v);
      if (!ignoreDuplicates) Object.assign(row,v);
      return this;
    }
    insert(v){this.rows.push({id:randomUUID(),revision:randomUUID(),last_check:"1970-01-01",...v});return this}
    run(){
      const data=this.rows.filter(r=>this.match.every(f=>f(r)));
      for(const r of data){
        if (this.change) Object.assign(r,this.change);
        if (this.remove) this.rows.splice(this.rows.indexOf(r),1);
      }
      return {data:structuredClone(data),error:null};
    }
    async maybeSingle(){return {data:this.run().data[0]??null,error:null}}
    then(f){return Promise.resolve(this.run()).then(f)}
  }
  const db={from:(table)=>new Query(table),rpc:async()=>({data:!source.limited,error:null})};
  const products=Array.from({length:25},(_,i)=>({barcode:"BAA1-"+(i+1),modelNo:"TTT"+(101+i),productStatus:"ACTIVE",
    productName:"상품 "+i,optionName:"단품",skuActive:true}));
  const sync=load("src/lib/partnerCatalogSync.ts",{
    "./partnerCatalog":catalog,"./partnerCatalogBuild":core,"./partnerCatalogVerify":verify,
    "./productDecisionLiveRefresh":{loadProductPlanningSnapshot:async()=>({products})},
    "./bcodeSalesClaims":{
      kstDay:()=>"2026-12-28", monthRange:m=>({end:m+"-28"}),
      periodMonths:()=>["2025-12",...Array.from({length:12},(_,i)=>"2026-"+String(i+1).padStart(2,"0"))],
    },
    "./bcodeSalesClaimsReport":{loadBcodeSalesClaimsMonth:async month=>{
      if(source.missing && month==="2026-06")throw Error("missing");
      return {month,through:month+"-28",quality:{ordersRead:5},
        days:[{day:month+"-02",bcode:"BAA1-1",orderUnits:["2026-06","2026-07"].includes(month)?30:1}]};
    }},
    "./shopling/shoplingReadClient":{
      shoplingReadConfigFromEnv:()=>({}),splitShoplingDateRange:()=>[{}],
      ShoplingReadClient:class {async read(){return products.map((p,i)=>({goods_key:String(100+i),model_no:p.modelNo,
        sale_status:"B",optStatus:"B",optPtnOptCd:p.barcode,optionName:"단품",prod_group:"도매1"}))}},
    },
    "./productGroupMarketRegistry":{PRODUCT_GROUP_MARKET_REGISTRY:[{productGroupType:"도매",mallKey:core.dome,accountIdLabel:"test"},
      {productGroupType:"도매",mallKey:core.cafe,accountIdLabel:account}]},
    "./receiptUniverseMarkets":{readPartnerMarkets:async(_,keys)=>[
      ...keys.map(key=>({id:key,key,account:"test",mall:core.dome,code:key+"000"})),
      ...keys.slice(0,2).map(key=>({id:key+"c",key,account,mall:core.cafe,code:key+"1"}))]},
    "./receiptMarketObservation":{readReceiptStorefront:async link=>{
      source.reads.push("dome");
      return {link,checkedAt:new Date().toISOString(),holdMarket:source.hold,state:"observed",base:source.price,
        onSale:source.domeSold!==link.code,stock:source.domeSold===link.code?0:15,pack:1,options:[]};
    }},
    "./receiptUniverseMarketOffer":{marketProductUrl,readPublicOffer:async(link,address,interpret)=>{
      const store=link.mall===core.cafe;
      source.reads.push(store?"store":"domeme");
      if(store && source.offline) return {state:"unavailable",link,holdMarket:source.blocked};
      const body=store ? '<script type="application/ld+json">'+JSON.stringify({"@type":"Product",url:address,offers:{
        "@type":"Offer",priceCurrency:"KRW",price:source.storePrice,availability:source.sold===link.code?"OutOfStock":"InStock"}})+'</script>' :
        "상품번호 "+(source.wrongPage?"999":link.code)+" 도소매사우루스 재고수량 "+(source.domemeSold===link.code?0:50)+"개 구매하기";
      return interpret(link,body,address,new Date().toISOString());
    }},
  });
  const job=load("src/lib/partnerCatalogJob.ts",{
    "./supabase/admin":{createSupabaseAdminClient:async()=>db},
    "./mobileWorkCenterAuth":{mobileWorkCenterConfig:()=>({ownerId:owner})},
    "./opsLoginBypass":identity,"./partnerCatalogSync":sync,"./partnerCatalogVerify":verify,
  },{Buffer,process:{env:{CRON_SECRET:"only-test",VERCEL_ENV:"production"}}});
  const images=load("src/lib/partnerCatalogImages.ts",{
    "./partnerCatalog":catalog,"./partnerCatalogVerify":verify,
    "./receiptUniverseMarketOffer":{readPublicOffer:async (link,address,interpret)=>{
      source.photoAddress=address;
      return interpret(link,"상품번호 "+(source.wrongPage?"999":link.code)+" 도소매사우루스 재고수량 2개 구매하기"+
        '<img alt="상품 섬네일 이미지" src="https://cdn1.domeggook.com/upload/item/test/test_img_760">',address,new Date().toISOString());
    }},
    "next/cache":{unstable_cache:f=>f},
    "./legacySeoInventoryCatalog":{loadLegacySeoInventoryCatalog:async models=>models.map(modelNo=>({
      modelNo,mainImageUrl:"http://img.shopling.co.kr/prodImg/"+modelNo+".jpg",memo:"fixture-secret",
    }))},
  },{URL});
  const route=load("src/app/api/partner-catalog/route.ts",{
    "@/lib/partnerCatalogImages":images,
    "@/lib/partnerCatalogJob":job,"@/lib/partnerCatalogAccounts":accountLib,"@/lib/partnerSite":site,
    "@/lib/supabase/admin":{createSupabaseAdminClient:async()=>db},
    "@/lib/supabase/currentUser":{getOpsCurrentUser:async()=>({user:source.user?{id:source.user}:null})},
    "@/lib/opsLoginBypass":{...identity,isOpsLoginTemporarilyDisabled:()=>source.bypass},
    "@/lib/mobileWorkCenterAuth":{mobileWorkCenterConfig:()=>({ownerId:owner})},
    "@/lib/partnerCatalog":catalog,"@/lib/partnerCatalogSync":sync,"@/lib/partnerCatalogVerify":verify,
  },{Buffer,File});
  async function call(data,key,origin="https://demo.local") {
    const base=key===undefined ? "https://demo.local" : "https://"+site.partnerHost;
    const headers=new Headers({origin:origin==="https://demo.local"?base:origin});
    if(key!==undefined){headers.set("x-partner-mode","member");headers.set("cookie",key)}
    if(data && !(data instanceof FormData))headers.set("content-type","application/json");
    const method=data?"POST":"GET";
    const r=await route[method](new Request(base+"/api/partner-catalog",{
      method,headers,body:data instanceof FormData?data:JSON.stringify(data)}));
    return {status:r.status,data:r.headers.get("content-type").includes("json") ? await r.json() : await r.text()};
  }
  async function publish(){
    let r=await call({action:"start"});
    for (let i=0;i<30 && r.data.running;i++)r=await call({action:"next"});
    assert.equal(r.status,200,JSON.stringify(r.data));
    assert.equal(r.data.running,false);
  }
  const auth=(body,cookie="")=>accountLib.accountRequest(db,owner,new Request(site.partnerUrl,{headers:{cookie}}),body);
  async function member(email="tester@example.com") {
    const {data}=await call({action:"memberInvite",email});
    const invite=data.url.split("#enroll=")[1];
    const credentials={action:"activate",email,invite,password:"unit test password 1!"};
    const res=await auth(credentials);
    assert.equal(res.status,200);
    const key=res.headers.get("set-cookie");
    assert.match(key,/HttpOnly; Secure; SameSite=Lax/);
    return {key:key.split(";")[0],credentials};
  }
  return {source,memory,call,publish,owner,job,member,auth,db};
}
function saurusHarness(t) {
  const h=harness(),key=randomBytes(32).toString("hex");
  const old=process.env.AI_SAURUS_OPS_BRIDGE_SECRET;
  process.env.AI_SAURUS_OPS_BRIDGE_SECRET=key;
  t.after(()=>{
    if(old===undefined)delete process.env.AI_SAURUS_OPS_BRIDGE_SECRET;
    else process.env.AI_SAURUS_OPS_BRIDGE_SECRET=old;
  });
  const sha=value=>createHash("sha256").update(value).digest("hex");
  const sign=(purpose,value)=>createHmac("sha256",key).update("saurus-partner-v1/"+purpose+"\n"+value).digest("hex");
  async function start(email,subject,signup=false) {
    const response=await h.auth({action:"saurusStart",signup});
    const cookie=response.headers.get("set-cookie");
    assert.match(cookie,/^__Host-dsm-signin=\w{64}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=1800$/);
    const target=new URL((await response.json()).target);
    assert.equal(target.origin+target.pathname,"https://ai-saurus.com/kr/partner-signin");
    assert.equal(target.searchParams.get("mode"),signup?"signup":"login");
    const [challenge,time,proof]=target.searchParams.get("state").split(".");
    assert.equal(proof,sign("start",challenge+"."+time));
    assert.equal(challenge,sha(cookie.split(";")[0].split("=")[1]));
    const code=randomBytes(32).toString("hex");
    const confirm=(overrides={},valid=true)=>{
      const raw=JSON.stringify({challenge,digest:sha(code),email,subject,at:Date.now(),...overrides});
      return accountLib.receiveSaurusIdentity(h.db,h.owner,new Request(new URL("/api/partner-account/identity",site.partnerUrl),{
        method:"POST",headers:{"x-partner-proof":valid?sign("identity",raw):"0".repeat(64)},body:raw,
      }));
    };
    const finish=(browser=cookie,secret=code)=>h.auth({action:"saurusFinish",code:secret},browser);
    return {confirm,finish};
  }
  const login=async(email,subject)=>{
    const s=await start(email,subject);
    assert.equal((await s.confirm()).status,200);
    return s.finish();
  };
  return {...h,start,login};
}

test("AI Saurus handoff requires a fresh signed identity, one browser and single use",async t=>{
  const {start,memory,source,auth}=saurusHarness(t);
  const email="reader@example.com",subject=randomUUID();
  const s=await start(email,subject,true);
  assert.equal((await s.confirm({},false)).status,403);
  assert.equal((await s.confirm({at:Date.now()-90000})).status,403);
  assert.equal((await s.finish()).status,409);
  assert.equal((await s.confirm()).status,200);
  assert.equal((await s.confirm()).status,409);
  assert.equal((await s.finish("")).status,409);
  assert.equal((await s.finish("__Host-dsm-signin="+"0".repeat(64))).status,409);
  assert.equal((await s.finish(undefined,"0".repeat(64))).status,409);
  const pending=await s.finish();
  assert.deepEqual(await pending.json(),{ok:true,pending:true});
  assert.doesNotMatch(pending.headers.get("set-cookie"),/__Host-dsm-partner=/);
  assert.equal(memory.partner_catalog_access.length,0);
  assert.equal((await s.finish()).status,409);
  const late=await start(email,subject);
  assert.equal((await late.confirm()).status,200);
  memory.partner_catalog_handoffs[0].expires_at=new Date(0).toISOString();
  assert.equal((await late.finish()).status,409);
  source.limited=true;
  assert.equal((await auth({action:"saurusStart"})).status,429);
});

test("AI Saurus approval is owner-only, pinned to the confirmed account and revocable",async t=>{
  const {call,login,memory,publish}=saurusHarness(t);
  await publish();
  const email="reader@example.com",subject=randomUUID();
  assert.equal((await (await login(email,subject)).json()).pending,true);
  const {rows:[row]}=(await call({action:"members"})).data;
  assert.equal(row.state,"승인 대기");
  assert.ok(row.saurus);
  assert.ok(!JSON.stringify(row).includes(subject));
  const approve={action:"memberApprove",id:row.id,email};
  assert.equal((await call(approve,"")).status,403);
  assert.equal((await call(approve)).status,200);
  assert.equal((await call(approve)).status,409);
  assert.equal((await login(email,randomUUID())).status,403);
  assert.equal((await login("other@example.com",subject)).status,403);
  const key=(await login(email,subject)).headers.get("set-cookie").split(";")[0];
  assert.equal((await call(undefined,key)).data.memberEmail,email);
  assert.equal((await call({...approve,action:"memberDisable"})).status,200);
  assert.equal((await call(undefined,key)).status,403);
  assert.equal((await login(email,subject)).status,403);
  assert.equal(memory.partner_catalog_members.length,1);
});

test("AI Saurus honours valid invites only and consumes them on first connection",async t=>{
  const {call,login,memory}=saurusHarness(t);
  for(const expired of [false,true]) {
    const email="invited"+Number(expired)+"@example.com";
    await call({action:"memberInvite",email});
    const row=memory.partner_catalog_members.at(-1);
    if(expired) row.invite_until=new Date(0).toISOString();
    const r=await login(email,randomUUID());
    assert.equal(r.status,expired?403:200);
    if(!expired) {
      assert.match(r.headers.get("set-cookie"),/__Host-dsm-partner=/);
      assert.equal(row.invite_hash,null);
    }
  }
});

test("email signup only requests a link and never replaces existing credentials",async()=>{
  const {auth,call,memory,member,source}=harness();
  await member("member@example.com");
  const original=structuredClone(memory.partner_catalog_members[0]);
  const email="new@example.com";
  for(const address of [original.email,email,email]) {
    const r=await auth({action:"requestSignup",email:address});
    assert.deepEqual(await r.json(),{ok:true,pending:true});
    assert.equal(r.headers.get("set-cookie"),null);
  }
  assert.deepEqual(memory.partner_catalog_members[0],original);
  assert.equal(memory.partner_catalog_members.length,2);
  const {id,active}=memory.partner_catalog_members[1];
  assert.equal(active,false);
  assert.equal((await call({action:"memberApprove",email,id})).status,409);
  const {url}=(await call({action:"memberReset",email,id})).data;
  const r=await auth({action:"activate",email,invite:url.split("#enroll=")[1],password:"test-only-long-password"});
  assert.equal(r.status,200);
  source.limited=true;
  assert.equal((await auth({action:"requestSignup",email})).status,429);
});
test("daily refresh is off by default and runs only for an authenticated, enabled dispatcher",async()=>{
  const {call,memory,job,member}=harness();
  const request=new Request("https://demo.local/",{headers:{
    authorization:"Bearer only-test","x-commerce-ops-task":job.taskKey,"x-commerce-ops-dispatcher":"1",
  }});
  assert.equal((await job.scheduledCatalog(new Request("https://demo.local/"))).status,403);
  await job.scheduledCatalog(request);
  assert.equal(memory.partner_catalog_state.length,0);
  const {key}=await member();
  assert.equal((await call({action:"automatic",enabled:true},key)).status,403);
  assert.equal((await call({action:"automatic",enabled:true})).status,200);
  assert.equal((await call()).data.admin.automatic,true);
  for(let i=0;i<15;i++) {
    const response=await job.scheduledCatalog(request);
    assert.ok(response.ok);
    if (!(await response.json()).busy) break;
  }
  assert.equal((await call()).data.items.length,25);
  assert.equal((await call({action:"automatic",enabled:false})).data.enabled,false);
});
test("each automatic publication reflects sales, delisting, restocking and repricing, including open tabs",async()=>{
  const {source,call,job,member,memory}=harness(),{key}=await member();
  const request=new Request("https://demo.local/",{headers:{
    authorization:"Bearer only-test","x-commerce-ops-task":job.taskKey,"x-commerce-ops-dispatcher":"1",
  }});
  await call({action:"automatic",enabled:true});
  const scan=async()=>{
    for(let i=0;i<20;i++) {
      const response=await job.scheduledCatalog(request);
      assert.ok(response.ok);
      const result=await response.json();
      if(!result.busy) {
        assert.ok(result.catalogStartedAt);
        return;
      }
    }
    assert.fail("worker did not finish");
  };
  await scan();
  const first=(await call(undefined,key)).data;
  assert.equal(first.items.length,25);
  assert.equal((await call()).data.admin.lastAutomatic,first.checked);
  const check={action:"changes",checked:first.checked,count:first.items.length};
  assert.deepEqual((await call(check,key)).data,{unchanged:true});
  assert.equal((await call(check,"expired")).status,403);
  const picks=Object.fromEntries(first.items.slice(0,2).map(p=>[p.model,catalog.copyChoice(p)]));
  assert.deepEqual(catalog.keepChoices(first.items,first.items,picks),picks);
  source.price=5100;source.storePrice=4600;source.sold="1001";source.domeSold="102000";source.domemeSold="103000";
  await scan();
  const second=(await call(check,key)).data;
  assert.equal(second.items.length,23);
  assert.equal(second.admin,undefined);
  assert.ok(!second.items.some(p=>["TTT103","TTT104"].includes(p.model)));
  assert.equal(second.items.find(p=>p.model==="TTT101").store,null);
  assert.deepEqual(second.items.find(p=>p.model==="TTT102").compare,{wholesale:5100,retail:4600});
  assert.deepEqual(catalog.keepChoices(first.items,second.items,picks),{});
  source.domeSold=source.domemeSold=source.sold=null;
  await scan();
  const current=memory.partner_catalog_state[0].published;
  current.items[0].trend="하락"; current.items[1].trend="상승"; current.items[2].trend="보합";
  const third=(await call(undefined,key)).data;
  assert.equal(third.items.length,25);
  assert.ok(third.items[0].store);
  assert.deepEqual(third.items.slice(0,3).map(p=>p.trend),[null,"상승","보합"]);
  assert.doesNotMatch(JSON.stringify(third),/하락/);
  assert.equal(current.items[0].trend,"하락");
});
test("scheduled catalog uses saved batches within the lease and yields before another slow monthly read",()=>{
  const {job}=harness();
  assert.equal(job.continueCatalogScan("월별 주문 확인",4999),true);
  assert.equal(job.continueCatalogScan("월별 주문 확인",5000),false);
  for (const step of ["샵플링 상품 조회","마켓 상품번호 연결","실제 판매 페이지 확인"]) {
    assert.equal(job.continueCatalogScan(step,30_000),true);
    assert.equal(job.continueCatalogScan(step,134_999),true);
    assert.equal(job.continueCatalogScan(step,135_000),false);
    assert.equal(job.continueCatalogScan(step,290_000),false);
  }
});
test("daily schedule is anchored to the catalog start only after a completed successful dispatch",async()=>{
  const dispatcher=load("src/lib/opsAdaptiveDispatcher.ts",{"next/server":{},"@/lib/supabase/admin":{}});
  const calls=[];
  const db={rpc:async(name,args)=>{
    calls.push([name,args]);
    return {data:name==="finish_ops_dispatch_task"?{finished:true}:{woken:true,next_run_at:"anchored"}};
  }};
  const input={taskKey:"partner-catalog-refresh",workerId:"test",outcome:"success",
    result:{body:{catalogStartedAt:new Date(Date.now()-7200_000).toISOString()}}};
  const result=await dispatcher.finishOpsDispatchTask(db,input);
  assert.equal(result.next_run_at,"anchored");
  assert.equal(calls[1][0],"wake_ops_dispatch_task");
  assert.ok(Math.abs(calls[1][1].p_delay_seconds-22*3600)<5);
  for (const patch of [{busy:true},{outcome:"failure"},{taskKey:"other"},{result:{}}])
    await dispatcher.finishOpsDispatchTask(db,{...input,...patch});
  assert.equal(calls.filter(c=>c[0]==="wake_ops_dispatch_task").length,1);
});
test("guide restores after exactly seven days and manual opening does not extend the deadline",()=>{
  const storage=new Map();
  const guide=load("src/lib/partnerCatalog.ts",{},{
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  });
  const day=86_400_000,start=Date.now();
  assert.equal(guide.guideHidden(start),false);
  assert.ok(guide.saveGuideChoice(true,start));
  assert.ok(guide.guideHidden(start+7*day-1));
  guide.saveGuideChoice(true,start+day);
  assert.equal(guide.guideHidden(start+7*day),false);
  guide.saveGuideChoice(false,start+day);
  assert.equal(guide.guideHidden(start+day),false);
  assert.equal(storage.size,0);
});
test("only a completed manual publication advances a pending daily run and leaves other work alone",async()=>{
  const {call,memory,source,publish}=harness();
  const task=memory.ops_dispatch_tasks[0];
  const other={task_key:"different-queue",enabled:true,next_run_at:"2020-01-01T00:00:00Z"};
  memory.ops_dispatch_tasks.push(other);
  await call({action:"automatic",enabled:true});
  const before=task.next_run_at;
  source.hold=true;
  await call({action:"start"});
  for(let i=0;i<14;i++) await call({action:"next"});
  assert.equal((await call({action:"next"})).status,409);
  assert.equal(task.next_run_at,before);
  source.hold=false;
  await call({action:"next"});
  await call({action:"next"});
  const since=Date.parse(memory.partner_catalog_state[0].progress.since);
  assert.equal(Date.parse(task.next_run_at),since+86400000);
  assert.equal(other.next_run_at,"2020-01-01T00:00:00Z");
  await call({action:"automatic",enabled:false});
  const disabled=task.next_run_at;
  await publish();
  assert.equal(task.next_run_at,disabled);
  assert.equal(task.enabled,false);
});
test("resumable all-model sync keeps the last complete snapshot on market hold and omits an incomplete season",async()=>{
  const {call,source,publish}=harness();
  await publish();
  const before=(await call()).data;
  assert.equal(before.items.length,25);
  assert.equal(before.items[0].season,"여름");
  assert.equal(before.months.length,12);
  source.hold=true;source.missing=true;
  await call({action:"start"});
  for(let i=0;i<14;i++)assert.equal((await call({action:"next"})).status,200);
  assert.equal((await call({action:"next"})).status,409);
  assert.deepEqual((await call()).data.items,before.items);
  source.hold=false;
  await call({action:"next"});
  await call({action:"next"});
  const next=(await call()).data;
  assert.equal(next.items.length,25);
  assert.equal(next.items[0].season,null);
  assert.deepEqual(next.admin.missing,["2026-06"]);
});
test("member accounts are isolated, one-use enrolment, session revocation, expiration and throttling",async()=>{
  const {call,source,memory,owner,member,auth}=harness();
  source.user=null;
  assert.equal((await call()).status,403);
  source.user=randomUUID();
  assert.equal((await call({action:"start"})).status,403);
  source.user=owner;
  source.bypass=true;
  assert.equal((await call({action:"members"},undefined,"https://other.local")).status,403);
  assert.equal((await call(undefined,"bad")).status,403);
  const {key,credentials}=await member();
  const second=await member("friend@example.org");
  assert.ok(!JSON.stringify(memory).includes(key.split("=")[1]));
  assert.ok(!JSON.stringify(memory).includes(credentials.password));
  assert.ok(!JSON.stringify(memory).includes(credentials.invite));
  assert.equal((await auth(credentials)).status,401);
  for(const action of ["start","memberInvite","memberApprove","members","memberDisable","next","remove","visibility"])
    assert.equal((await call({action},key)).status,403);
  const email=credentials.email;
  assert.equal((await call(undefined,key)).data.memberEmail,email);
  const {rows}=(await call({action:"members"})).data;
  assert.equal(rows.length,2);
  const id=rows.find(m=>m.email===email).id;
  assert.equal((await call({action:"memberDisable",email,id})).status,200);
  assert.equal((await call(undefined,key)).status,403);
  assert.equal((await call(undefined,second.key)).status,200);
  const reset=(await call({action:"memberReset",email,id})).data.url.split("#enroll=")[1];
  assert.equal((await auth({...credentials,invite:reset})).status,200);
  assert.equal((await call(undefined,key)).status,403);
  const login={action:"login",email,password:credentials.password};
  assert.equal((await auth({...login,password:"wrong"})).status,401);
  const actual=await auth(login);
  assert.equal(actual.status,200);
  const active=actual.headers.get("set-cookie").split(";")[0];
  assert.equal((await call(undefined,active)).status,200);
  await auth({action:"logout"},active);
  assert.equal((await call(undefined,active)).status,403);
  source.limited=true;
  assert.equal((await auth(login)).status,429);
  for(const s of memory.partner_catalog_access)s.expires_at="2001-01-01";
  assert.equal((await call(undefined,second.key)).status,403);
});
test("dedicated partner host only serves the catalog and member endpoints",()=>{
  const action=(path,method="GET")=>site.siteAction(new Request(new URL(path,site.partnerUrl),{method}));
  assert.equal(action("/"),"home");
  assert.equal(action("/partners/products"),"allow");
  assert.equal(action("/api/partner-catalog","POST"),"allow");
  assert.equal(action("/api/partner-account","POST"),"allow");
  assert.equal(action("/api/partner-account/identity","POST"),"allow");
  assert.equal(action("/api/partner-account/identity"),"deny");
  assert.equal(action("/partner-catalog"),"deny");
  assert.equal(action("/login"),"deny");
  assert.equal(action("/api/cron/ops-dispatcher"),"deny");
  assert.equal(action("/partners/products","POST"),"deny");
  assert.equal(site.siteAction(new Request("https://demo.local/partner-catalog")),"ops");
});
test("private proof, file, model membership and conditional publication are rechecked for every request",async()=>{
  const {call,publish,member}=harness();
  await publish();
  const {key}=await member();
  const form=new FormData();
  form.append("model","TTT999");form.append("number","TEST-01");form.append("kind","KC");
  form.append("file",new File(["%PDF-1.5\n%%EOF"],"demo.pdf",{type:"application/pdf"}));
  assert.equal((await call(form)).status,400);
  form.set("model","TTT101");
  assert.equal((await call(form,key)).status,403);
  assert.equal((await call(form)).status,200);
  const doc=(await call()).data.proofs[0];
  assert.ok(doc.file && !doc.visible);
  const download={action:"download",id:doc.id};
  const publicData=(await call(undefined,key)).data;
  assert.equal(publicData.proofs.length,0);
  assert.doesNotMatch(JSON.stringify(publicData),/admin|refs|account|units|TEST-01|payload|skuId/);
  assert.equal((await call(download,key)).status,403);
  await call({action:"visibility",id:doc.id,visible:true});
  assert.equal((await call(undefined,key)).data.proofs[0].number,"TEST-01");
  assert.match((await call(download,key)).data,/%PDF/);
  await call({action:"remove",id:doc.id});
  assert.equal((await call(download,key)).status,403);
});
test("copy ignores missing or offline Cafe24 and checks both wholesale channels",async()=>{
  const {call,publish,source}=harness();
  await publish();
  const {items,checked}=(await call()).data;
  const first=items[0], code=first.listings[0].code;
  const command={action:"verify",rows:[{model:first.model,code,b:first.listings[0].variants[0].b}],checked};
  assert.equal(first.image,"https://img.shopling.co.kr/prodImg/"+first.model+".jpg");
  assert.doesNotMatch(JSON.stringify(items),/fixture-secret/);
  source.reads.length=0;
  assert.deepEqual((await call(command)).data.codes,[code]);
  assert.deepEqual(source.reads.sort(),["dome","domeme"]);
  const rows=items.slice(0,3).map(p=>({model:p.model,code:p.listings[0].code,b:p.listings[0].variants[0].b}));
  source.sold=first.store.code;
  assert.ok(!items[2].store);
  const picks=Object.fromEntries(rows.map(({model,code,b})=>[model,{code,b}]));
  assert.deepEqual(catalog.keepChoices(items,items.map(p=>({...p,store:null,stores:[]})),picks),picks);
  assert.deepEqual((await call({...command,rows})).data.codes,rows.map(r=>r.code));
  source.offline=source.blocked=true;
  source.storePrice++;
  source.reads.length=0;
  assert.deepEqual((await call({...command,rows})).data.codes,rows.map(r=>r.code));
  assert.ok(!source.reads.includes("store"));
  source.domeSold=rows[1].code;
  source.domemeSold=rows[0].code;
  const partial=(await call({...command,rows})).data;
  assert.deepEqual(partial.codes,[rows[2].code]);
  assert.deepEqual(partial.failed,[first.model,rows[1].model]);
  source.domeSold=source.domemeSold=null;
  source.price++;
  assert.deepEqual((await call(command)).data.failed,[first.model]);
  source.price--;source.wrongPage=true;
  assert.deepEqual((await call(command)).data.codes,[]);
  assert.equal((await call({...command,checked:"stale"})).status,409);
});
test("only public product photos pass through to the catalog",()=>{
  const {publicPhoto}=load("src/lib/partnerCatalogImages.ts",{
    "./partnerCatalog":catalog,"./partnerCatalogVerify":verify,"./receiptUniverseMarketOffer":{},
    "next/cache":{unstable_cache:f=>f},"./legacySeoInventoryCatalog":{},
  },{URL});
  for(const value of ["https://example.org/a.jpg","https://img.shopling.co.kr/prodImg/a.jpg?token=x",
    "https://guest@gi.esmplus.com/a.jpg","https://ai-saurus.com/api/private/a","javascript:alert(1)",
    "https://demo.supabase.co/storage/v1/object/sign/product-launch-assets/a.jpg"])
    assert.equal(publicPhoto(value),undefined);
  const photo="https://demo.supabase.co/storage/v1/object/public/product-launch-assets/a.jpg?v=1";
  assert.equal(publicPhoto(photo),photo);
});
test("thumbnail fallback requires a member, a current model and the right store page",async()=>{
  const {source,call,publish,member,memory}=harness();
  await publish();
  const {key}=await member();
  const request={action:"photo",model:"TTT101",code:"999",url:"https://example.org"};
  assert.equal((await call(request,"invalid")).status,403);
  assert.equal((await call({...request,model:"TTT999"},key)).status,403);
  assert.equal(source.photoAddress,undefined);
  const r=await call(request,key);
  assert.deepEqual(r.data,{image:"https://cdn1.domeggook.com/upload/item/test/test_img_760"});
  assert.equal(source.photoAddress,catalog.urls("100000").도매매);
  source.wrongPage=true;
  assert.equal((await call(request,key)).data.image,null);
  memory.partner_catalog_state[0].published.items[0].listings[0].checked="2001-01-01";
  assert.equal((await call(request,key)).status,403);
});
