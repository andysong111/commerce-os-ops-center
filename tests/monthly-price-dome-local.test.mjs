import test from "node:test";
import assert from "node:assert/strict";
import {loadModule} from "./monthly-price-module.mjs";
test("A4 copy / A25 mapping require the owner, active queue and one durable claim for each native save",async()=>{
  const link={id:"3377209",key:"121080",mall:"SMALL_00069",account:"fixture",code:"64626599"};
  const a={row:{link,group:"도매1"},sourceCode:"BCE5-1f",cloneCode:"BCE5-1f_DOME_121080"};
  let stage="copy",owner=true,turn=true,same=true,fail=false;
  const receipts=new Set();
  const db={from:()=>({
    insert:async row=>{
      if(fail)return {error:{code:"DB_UNAVAILABLE"}};
      if(receipts.has(row.source_event_id))return {error:{code:"23505"}};
      receipts.add(row.source_event_id);return {error:null};
    },
    select:()=>({eq:(_c,k)=>({maybeSingle:async()=>({data:receipts.has(k)?{id:1}:null})})})})};
  const {POST}=loadModule("../src/app/api/china-order-manager/receipt-universe/dome-split/local/route.ts",{
    "@/lib/receiptUniverseAuth":{receiptOwnerError:async()=>owner?null:new Response(null,{status:403})},
    "@/lib/opsLoginBypass":{isSameOriginOpsRequest:()=>same},
    "@/lib/receiptDomeSplitStore":{prepareDomeSplits:async()=>[a],inspectDomeSplit:async()=>({state:stage,clone:stage==="copy"?"":"900001"})},
    "@/lib/monthlyPriceCore":{monthlyMonth:x=>x,purchaseRunDraftId:x=>x},
    "@/lib/shoplingCardQueueStore":{requireCorrectionTurn:async(k,t)=>{if(!turn || k!=="receipt-correction:fixture:2026-11" || !t?.id)throw Error("queue");}},
    "@/lib/monthlyPriceStore":{monthlyDb:async()=>db}
  });
  const args={draftId:"fixture",month:"2026-11",linkId:link.id,expectedKey:link.key,ticket:{id:"x"},cloneCode:a.cloneCode};
  const send=(action,more={})=>POST(new Request("https://fixture.invalid/",{method:"POST",body:JSON.stringify({...args,action,...more})}));
  const claim=()=>send("claim",{phase:"copy",clone:""});
  same=false;assert.equal((await claim()).status,403);same=true;
  owner=false;assert.equal((await claim()).status,403);owner=true;
  turn=false;assert.equal((await claim()).status,409);turn=true;
  assert.equal((await send("claim",{phase:"copy",clone:"",expectedKey:"121081"})).status,409);
  fail=true;assert.equal((await claim()).status,409);fail=false;
  const racing=await Promise.all([claim(),claim()]);assert.equal((await Promise.all(racing.map(r=>r.json()))).filter(r=>r.permitted).length,1);
  assert.equal((await (await send("inspect")).json()).pending,true);
  stage="map";assert.equal((await claim()).status,409);
  assert.equal((await (await send("claim",{phase:"map",clone:"900001"})).json()).permitted,true);
  stage="ready";assert.equal((await (await send("inspect")).json()).state,"ready");
  assert.equal((await (await send("claim",{phase:"map",clone:"900001"})).json()).permitted,false);assert.equal(receipts.size,2);
});
