import assert from "node:assert/strict";
import test from "node:test";
import { loadPurchaseCycleModule as load } from "./helpers/purchaseCycleHarness.mjs";
import * as catalog from "../src/lib/partnerCatalog.ts";
import * as core from "../src/lib/partnerCatalogBuild.ts";
import * as verify from "../src/lib/partnerCatalogVerify.ts";
import * as identity from "../src/lib/opsLoginBypass.ts";
import * as accountLib from "../src/lib/partnerCatalogAccounts.ts";
import * as site from "../src/lib/partnerSite.ts";
import { randomUUID } from "node:crypto";

// The route and the full state machine run here. No market, credentials or customer rows are used.
function harness() {
  const memory = {partner_catalog_members:[],partner_catalog_state:[],partner_catalog_documents:[],partner_catalog_access:[],
    ops_dispatch_tasks:[{task_key:"partner-catalog-refresh",enabled:false}]};
  const owner=randomUUID();
  const source={user:owner,bypass:false,hold:false,price:3900,missing:false,wrongPage:false};
  class Query {
    constructor(table){this.rows=memory[table];this.match=[]}
    select(){return this}
    order(){return this}
    range(){return this}
    eq(k,v){this.match.push(row=>row[k]===v);return this}
    lt(k,v){this.match.push(row=>row[k]<v);return this}
    update(v){this.change=v;return this}
    delete(){this.remove=true;return this}
    upsert(v,{ignoreDuplicates}) {
      const row=this.rows.find(i=>i.owner_id===v.owner_id);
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
    "./productGroupMarketRegistry":{PRODUCT_GROUP_MARKET_REGISTRY:[{productGroupType:"도매",mallKey:core.dome,accountIdLabel:"test"}]},
    "./receiptUniverseMarkets":{readPartnerMarkets:async(_,keys)=>keys.map(key=>({id:key,key,account:"test",mall:core.dome,code:key+"000"}))},
    "./receiptMarketObservation":{readReceiptStorefront:async link=>({link,checkedAt:new Date().toISOString(),
      holdMarket:source.hold,state:"observed",base:source.price,onSale:true,stock:15,pack:1,options:[]})},
    "./receiptUniverseMarketOffer":{readPublicOffer:async(link,address,interpret)=>interpret(link,
      "상품번호 "+(source.wrongPage?"999":link.code)+" 도소매사우루스 재고수량 50개 구매하기",address,new Date().toISOString())},
  });
  const job=load("src/lib/partnerCatalogJob.ts",{
    "./supabase/admin":{createSupabaseAdminClient:async()=>db},
    "./mobileWorkCenterAuth":{mobileWorkCenterConfig:()=>({ownerId:owner})},
    "./opsLoginBypass":identity,"./partnerCatalogSync":sync,"./partnerCatalogVerify":verify,
  },{Buffer,process:{env:{CRON_SECRET:"only-test",VERCEL_ENV:"production"}}});
  const route=load("src/app/api/partner-catalog/route.ts",{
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
  return {source,memory,call,publish,owner,job,member,auth};
}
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
  for(const action of ["start","memberInvite","members","memberDisable","next","remove","visibility"])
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
test("copy rechecks both sales pages and blocks a stale or changed price",async()=>{
  const {call,publish,source}=harness();
  await publish();
  const {items,checked}=(await call()).data;
  const first=items[0], code=first.listings[0].code;
  const command={action:"verify",rows:[{model:first.model,code}],checked};
  assert.deepEqual((await call(command)).data.codes,[code]);
  source.price++;
  assert.deepEqual((await call(command)).data.failed,[first.model]);
  source.price--;source.wrongPage=true;
  assert.deepEqual((await call(command)).data.codes,[]);
  assert.equal((await call({...command,checked:"stale"})).status,409);
});
