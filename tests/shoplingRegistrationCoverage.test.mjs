import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {webcrypto} from "node:crypto";
import {strFromU8,unzipSync} from "fflate";
import {GET as seo} from "../src/app/api/shopling-market-group-canary/v0351/download/route.ts";
import {GET as launch} from "../src/app/api/shopling-account-title-bridge/download/route.ts";
import {getMarketsForProductGroup} from "../src/lib/productGroupMarketRegistry.ts";
import {registrationGuardSource, registrationMarket} from "../src/lib/shoplingRegistrationCoverage.ts";
import {reviewMarketReport} from "../src/lib/shoplingRegistrationReadback.ts";
import {categoryReady,checkSupplierCategory,matchCategory,processCategoryQueue} from "../local-agent/src/onchannel-registration.mjs";

const guardSource = await registrationGuardSource();
const ctx = {crypto:webcrypto,TextEncoder,chrome:{runtime:{sendMessage:async m=>({...m,ready:true})}}};
vm.runInNewContext(guardSource,ctx);
const guard = ctx.shoplingRegistrationCoverage;
const identity = group => {
  const {profile,prefix} = registrationMarket(group);
  return {profile,productGroupKey:group,ptnGoodsCd:prefix+"_test",goodsKey:"123456",searchCode:prefix};
};
const report = {outcome:"sent",reasonCode:"original",message:"receipt"};
const product={goods_key:"123456",ptn_goods_cd:"DM1_test",prod_nm:"여행용 물병",prod_group:"도매1번",cate_all_nm:"생활 > 주방 > 물병"};
const link = group => {
  const m=registrationMarket(group);
  return {key:"123456",mall:m.mall,account:m.accountIdLabel,id:"876543",code:group==="retail1"?"10007999999":"CH12345"};
};
const reader = (links,products=[product]) => () => ({links:async()=>links,products:async()=>products});

test("SEO and launch installers ship the identical guard before choosing IDs and immediately before send",async()=>{
  for (const [get,name] of [[seo,"content-group-canary.mjs"],[launch,"content-shopling-pipeline.js"]]) {
    const files=unzipSync(new Uint8Array(await (await get()).arrayBuffer()));
    assert.match(JSON.parse(strFromU8(files["manifest.json"])).description,/온채널 표준매핑 확인/);
    const script=strFromU8(files[name]);
    assert.ok(script.startsWith(guardSource));
    assert.ok(script.includes("coverage.choose("));
    assert.ok(script.includes("await verifyTemplates("));
    assert.ok(script.includes("market_templates_changed"));
    assert.ok(!guardSource.includes(registrationMarket("retail1").accountIdLabel));
    new Function(script);
  }
});
const base = {isConnected:true,disabled:false,checked:false,
  getClientRects:()=>[{}],ownerDocument:{defaultView:{getComputedStyle:()=>({visibility:"visible"})}},
  click(){ this.checked=!this.checked; }};

// A18 notice 31579. Exercise the delivered popup workers, including the async
// handoff before the submit button. These controls cannot contact a marketplace.
const mappedLabel = "매핑된 카테고리로 전송";
const fallbackLabel = "매핑된 카테고리가 없을시, 무시하고 쇼핑몰기본정보의 카테고리로 전송";
function mappingPopup() {
  const radios = [];
  const add = (name,label,checked=false) => {
    const radio = {...base,name,labels:[{textContent:label}],value:String(radios.length),checked,
      click() {
        for (const peer of radios) if (peer.name === name) peer.checked = peer === this;
      }};
    radios.push(radio);
    return radio;
  };
  const off=add("mapping","매핑적용안함",true);
  const map=add("mapping",mappedLabel);
  const error=add("fallback","매핑된 카테고리가 없을시 에러 출력",true);
  const fallback=add("fallback",fallbackLabel);
  const template=add("mall_category","22477",true);
  template.disabled=true;
  const boxes=[];
  const doc={querySelectorAll:selector=>selector.includes("checkbox")?boxes:radios};
  doc.boxes=boxes;
  return {doc,radios,add,off,map,error,fallback,template};
}

test("A18 OnChannel 31579 requires two distinct enabled choices and never overrides a reset at readback",()=>{
  const {doc,map,off,error,fallback,template,add}=mappingPopup();
  const check=apply=>guard.categoryMapping(doc,apply);
  assert.equal(check(false),false);
  assert.equal(check(true),true);
  assert.ok(map.checked && fallback.checked && !off.checked && !error.checked && template.checked);
  error.click();
  assert.equal(check(false),false);
  assert.ok(error.checked && !fallback.checked);
  fallback.disabled=true;
  assert.equal(check(true),false);
  fallback.disabled=false;
  fallback.form={};
  assert.equal(check(true),false);
  fallback.form=map.form;
  fallback.name=map.name;
  assert.equal(check(true),false);
  fallback.name="fallback";
  fallback.labels[0].textContent="매핑된 카테고리가 없을시 에러 출력";
  assert.equal(check(true),false);
  fallback.labels[0].textContent=fallbackLabel.replace(", ","\n");
  map.labels=[];
  map.nextSibling={textContent:mappedLabel,nextSibling:{tagName:"BR",nextSibling:{textContent:"(매핑된 카테고리가 자동 선택되어집니다.)"}}};
  assert.equal(check(true),true);
  add("other",mappedLabel);
  assert.equal(check(false),false);
});

test("A18 re-reads the fallback group after mapping enables it and detects a competing radio reset",()=>{
  const {doc,map,fallback}=mappingPopup();
  fallback.disabled=true;
  const click=map.click.bind(map);
  map.click=()=>{click();fallback.disabled=false;};
  fallback.click=()=>{fallback.checked=true;map.checked=false;};
  assert.equal(guard.categoryMapping(doc,true),false);
  assert.ok(fallback.checked && !map.checked);
});

for (const [route,asset,isSeo] of [[seo,"content-group-canary.mjs",true],[launch,"content-shopling-pipeline.js",false]]) {
  test((isSeo?"SEO":"Launch")+" A18 OnChannel 31579 checks both category choices after the lock and before the only click",async()=>{
    const script=strFromU8(unzipSync(new Uint8Array(await (await route()).arrayBuffer()))[asset]);
    function fn(name) {
      const start=script.search(new RegExp("  (?:async )?function "+name+"\\("));
      assert.ok(start>=0,name);
      return script.slice(start,script.indexOf("\n  }",start)+4);
    }
    const worker=isSeo?"drivePreProd":"handlePreProdChoiceWorker";
    const apply=isSeo?"applyPreProdMapping":"applyMappingSelections";
    for (const variant of ["normal","SSG","reset map","reset fallback","missing","disabled","ignored click"]) {
      const p=mappingPopup(), task=identity(variant==="SSG"?"retail1":"wholesale1");
      if(variant==="missing") p.radios.splice(p.radios.indexOf(p.map),1);
      if(variant==="disabled") p.fallback.disabled=true;
      if(variant==="ignored click") p.map.click=()=>{};
      const state={task,status:"running",stage:"pre_profile_selected",preprodSignature:"[]"};
      const button={isConnected:true,matches:()=>false}, failures=[], clicks=[];
      if (variant==="SSG") {
        task.launchItemId="ssg-test";
        p.add("option","옵션명",true);
        p.add("option","쇼핑몰별 옵션명");
        for (const r of p.radios) r.matches=()=>false;
        p.doc.boxes.push({...base,matches:()=>false,labels:[{textContent:"쇼핑몰 옵션(쿠팡·토스)"}]},
          {...base,matches:()=>false,checked:true,labels:[{textContent:"이미 등록되었거나 전송중인 쇼핑몰 계정은 제외하고 등록"}]});
      }
      const reset=()=>{
        if(variant==="reset map") p.off.click();
        if(variant==="reset fallback") p.error.click();
        return {ok:true};
      };
      const submit=()=>clicks.push([p.map.checked,p.fallback.checked]);
      const choose=pattern=>{
        const hit=p.radios.find(r=>!r.disabled && pattern.test(r.labels[0].textContent));
        if (!hit) return !pattern.source.includes("카테고리");
        if (!hit.checked) hit.click();
        return hit.checked;
      };
      const context={document:p.doc, task,state,
        shoplingRegistrationCoverage:{...guard,templates:async()=>true},
        chooseRadio:choose,selectChoiceByLabel:choose,
        buttons:()=>[button],nearestButton:()=>button,click:submit,clickElement:submit,
        failTask:(_,reason)=>failures.push(reason),reportResult:(_t,_o,reason)=>failures.push(reason),
        ShoplingRecoveryV0343:{constants:{},inspectBasics:()=>({ok:true,groups:[]}),isDiagnostic:()=>false},
        storageGet:()=>({}),savedProfileSelect:()=>({}),optionText:()=>task.profile,
        getWorkerState:()=>state,reserveSerialA18StepV0351:()=>true,
        patchWorkerState:(_s,patch)=>{if (patch.stage==="submit_clicked") reset();return state;},
        PIPE_MARKET_ARM_SUBMIT_MESSAGE:"arm",sendRuntimeMessage:()=>({ok:true}),reportStage:reset,setTimeout:()=>{}};
      await vm.runInNewContext(fn(apply)+"\n"+fn(worker)+"\n"+worker+(isSeo?"(state)":"('mock',task)"),context);
      const allowed=variant==="normal" || variant==="SSG";
      assert.deepEqual(clicks,allowed?[[true,true]]:[],variant);
      if(variant==="SSG")assert.ok(p.doc.boxes.every(b=>b.checked));
      assert.deepEqual(failures,allowed?[]:[variant.startsWith("reset")?"category_mapping_changed":"mapping_controls_missing"],variant);
      assert.ok(p.template.checked);
    }
  });
}
function inputs(markets) {
  return markets.map(m=>{
    const tr={cells:[{textContent:m.marketName},{textContent:m.accountIdLabel}],innerHTML:m.mallKey};
    return {...base,type:"checkbox",closest:()=>tr};
  });
}
function popup(markets, target) {
  const checks=markets.map(()=>({...base,checked:true}));
  const row={isConnected:true,querySelectorAll:()=>checks,
    textContent:"선택된 쇼핑몰/ID"+markets.map(m=>m.marketName+"/"+m.accountIdLabel).join("")};
  const cells=["선택된 쇼핑몰/ID","[필수] [쇼핑몰기본정보]","[선택2] [쇼핑몰배송정보]"].map((textContent,i)=>({
    ...base,textContent,closest:()=>row,getBoundingClientRect:()=>({bottom:20,left:i*100,right:i*100+80}),
  }));
  const radios=markets.flatMap((m,i)=>["basic","shipping"].map((kind,j)=>{
    const hit=m.mallKey===target.mall;
    const id=hit?target[kind]:"1111";
    const tr={cells:[{textContent:id+m.accountIdLabel},{textContent:"1"}],querySelectorAll:()=>[1]};
    return {...base,name:kind+i,value:id,checked:!hit,closest:()=>tr,
      getBoundingClientRect:()=>({left:110+j*100,width:10,top:50+i*10})};
  }));
  const doc={querySelectorAll:q=>q==="td,th"?cells:radios};
  return {doc,checks,radios,row};
}
for (const [group,size] of [["wholesale1",6],["retail1",12]]) {
  const target=registrationMarket(group),task=identity(group);
  const markets=getMarketsForProductGroup(target.profile);
  test(group+" includes one exact new seller despite partial saved search; stale/foreign rows never pass",async()=>{
    const boxes=inputs(markets);
    assert.equal(boxes.length,size);
    const i=markets.findIndex(m=>m.mallKey===target.mall);
    const extra=inputs([{...target,accountIdLabel:"different"}]);
    assert.equal(await guard.choose(task,boxes.concat(extra),"probe"),true);
    assert.ok(boxes.every(b=>!b.checked));
    assert.equal((await guard.choose(task,boxes.concat(extra),true)).selectedCount,size);
    assert.equal(extra[0].checked,false);
    boxes[i].checked=false;
    const previous=boxes.filter((_,n)=>n!==i);
    previous.forEach(b=>b.checked=true);
    assert.equal(await guard.choose(task,previous,true),null);
    assert.equal((await guard.choose(task,boxes,true)).selectedCount,size);
    assert.equal(boxes[i].checked,true);
    assert.equal(await guard.choose(task,[...boxes,...inputs([target])],false),null);
    assert.equal(await guard.choose(task,[...boxes,{...inputs([{...target,accountIdLabel:"other"}])[0],checked:true}],false),null);
    assert.equal(await guard.choose({...task,profile:"소매2"},boxes,true),null);
    boxes[i].closest().cells[1].textContent="other";
    assert.equal(await guard.choose(task,boxes,false),null);
  });
  test(group+" binds mandatory seller, basic and shipping columns, rejects a changed popup",async()=>{
    const {doc,checks,radios,row}=popup(markets,target);
    assert.equal(await guard.templates(task,doc,false),false);
    assert.equal(await guard.templates(task,doc,true),true);
    assert.equal(await guard.templates(task,doc,false),true);
    const radio=radios.find(r=>r.value===target.shipping);
    radio.closest().cells[0].textContent="unknown";
    assert.equal(await guard.templates(task,doc,true),false);
    radio.closest().cells[0].textContent=target.shipping+target.accountIdLabel;
    checks[0].checked=false;
    assert.equal(await guard.templates(task,doc,true),false);
    checks[0].checked=true;
    row.textContent=row.textContent.replace(target.marketName+"/","다른몰/");
    assert.equal(await guard.templates(task,doc,true),false);
  });
  test(group+" empty A18, duplicate links or same login on the wrong market cannot imply successful registration",async()=>{
    const good=link(group);
    for(const outcome of ["sent","already_registered"]) {
      for(const bad of [[],[good,good],...[{account:"other"},{key:"333333"},{id:""},{code:""},{mall:group==="wholesale1"?"SMALL_00019":"SMALL_00177"}].map(p=>[{...good,...p}])]) {
        const result=await reviewMarketReport(task,{...report,outcome},reader(bad));
        assert.equal(result.outcome,"confirm_needed");
        assert.equal(result.review.originalOutcome,outcome);
      }
      const checked=await reviewMarketReport(task,{...report,outcome},reader([good]));
      assert.equal(checked.review.state,group==="wholesale1"?"category_pending":"verified");
      assert.equal(checked.outcome,outcome);
    }
  });
}

const task = (await reviewMarketReport(identity("wholesale1"),report,reader([link("wholesale1")]))).review;
test("blank prod_group observed on December 22 requires verified registry evidence and never overrides a conflicting group",async()=>{
  for(const [prod_group,registryVerified,expected] of [["",false,"link_check"],["",true,"category_pending"],["소매1번",true,"link_check"]]) {
    const result=await reviewMarketReport({...identity("wholesale1"),registryVerified},report,
      reader([link("wholesale1")],[{...product,prod_group}]));
    assert.equal(result.review.state,expected);
  }
});
const owner="00000000-0000-4000-8000-000000000004";
const peers = ["DM1","DM2","DM3","DM4","SM1","SM2"].map((prefix,i)=>({
  owner_id:owner,claim_run_id:"sample-claim",goods_key:String(123456+i),launch_item_id:"one",model_number:"sample",
  ptn_goods_cd:prefix+"_test",product_group_key:i<4?"wholesale"+(i+1):"retail"+(i-3),status:"sent",market_status:"sent",
  registration_review:i?null:task,
}));
const detail={id:3,prd_code:"CH12345",product_nm:"물병",store_code:"50000001",cate_first:"생활",cate_second:"주방",cate_third:"물병"};
const other={...detail,store_code:"50000002",cate_third:"컵"};
const catalog=[detail,other];
const key="fake-supplier-readonly";
test("category work waits for the matching six groups and never calls the API for SSG, incomplete or stale evidence",async()=>{
  const fail=()=>assert.fail("unexpected API");
  for (const batch of [peers.slice(0,5),peers.concat(peers[1]),peers.map((p,i)=>i===1?{...p,status:"queued"}:p),
    peers.map((p,i)=>i===1?{...p,owner_id:"other"}:p),peers.map((p,i)=>i===1?{...p,ptn_goods_cd:"DM2_other"}:p)])
    assert.equal(await checkSupplierCategory(peers[0],batch,key,fail),null);
  assert.equal(await checkSupplierCategory(peers[4],peers,key,fail),null);
  assert.equal(categoryReady(peers[0],peers),true);
  const held=await reviewMarketReport(identity("wholesale1"),report,reader([link("wholesale1")],[{...product,ptn_goods_cd:"wrong"}]));
  assert.equal(held.outcome,"confirm_needed");
});
test("supplier detail and full paths must agree; ambiguous categories, missing fields and gosi numbers cannot authorize a write",async()=>{
  assert.equal(matchCategory(task,detail,catalog).state,"category_verified");
  assert.equal(matchCategory(task,other,catalog).candidates[0].code,detail.store_code);
  assert.equal(matchCategory(task,other,catalog).state,"category_review");
  for(const bad of [[],null,[detail,detail],[detail,{...detail,store_code:"50000009"}],[{cate_num:123}]])
    assert.equal(matchCategory(task,detail,bad).state,"category_review");
  assert.equal(matchCategory(task,{...detail,prd_code:"CH111"},catalog).state,"category_review");
  await assert.rejects(checkSupplierCategory(peers[0],peers,key,async()=>new Response("",{status:403})),/403/);
});
test("local supplier job uses GET only, keeps pricing and stock untouched and checks the conditional ledger write",async()=>{
  const calls=[];
  const mock=async(url,init)=>{
    if (typeof url==="string"){
      assert.equal(init.method,"GET");
      assert.equal(init.redirect,"error");
      assert.equal(init.headers.Authorization,"Bearer "+key);
      calls.push(url);
      return Response.json({status:200,meta:{api_type:"openapi"},result:url.endsWith("category")?catalog:other});
    }
    assert.equal(url.searchParams.get("owner_id"),"eq."+owner);
    if(init.method==="GET") return Response.json(url.searchParams.has("limit") && url.searchParams.get("limit")==="1"?[peers[0]]:peers);
    assert.equal(init.method,"PATCH");
    assert.equal(url.searchParams.get("registration_review->>linkId"),"eq."+task.linkId);
    const patch=JSON.parse(init.body);
    assert.deepEqual(Object.keys(patch).sort(),["message","registration_review","updated_at"]);
    assert.equal(patch.registration_review.state,"category_review");
    assert.ok(!init.body.includes(key));
    return Response.json([{goods_key:"123456",registration_review:patch.registration_review}]);
  };
  const config={onchannelOwnerId:owner,supabaseUploadEnabled:true,supabaseSecretKey:"mock",supabaseUrl:"https://fixture.supabase.co"};
  assert.equal(await processCategoryQueue(config,async()=>key,mock),"category_review");
  assert.deepEqual(calls,["https://api.onch3.co.kr/openapi/supplier/product/CH12345","https://api.onch3.co.kr/openapi/common/category"]);
});
