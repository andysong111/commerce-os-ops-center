import test from "node:test";
import assert from "node:assert/strict";
import {assertStageLinks, planMarketRows, serialCursor, validateBatchReceipt, stageBatch} from "../src/lib/receiptSerialFlow.ts";

const groups=[{keys:["120122"],malls:[]}];
const rows=Array.from({length:401},(_,i)=>({id:String(3374932+i),key:"120122",label:"셀파",mall:"SMALL_00116"}));
const plan=planMarketRows("parent","receipt",groups,rows);
test("a missing account on a second market cannot disappear between on-sale and price or option submission",()=>{
  const links=[rows[0],{...rows[1],mall:"SMALL_00069"}];
  const parent=planMarketRows("parent","receipt",groups,links);
  for (const stage of ["options","price","pricedOptions"]) {
    const selected=[{keys:["120122"],malls:["SMALL_00116","SMALL_00069"]}];
    assert.throws(()=>assertStageLinks(planMarketRows(stage,"scope",selected,[links[0]]),parent,selected),/누락/);
    assert.doesNotThrow(()=>assertStageLinks(planMarketRows(stage,"scope",selected,[...links].reverse()),parent,selected));
  }
});
const receipt=b=>({token:b.token,popup:15,frame:0,rows:b.rows.map((r,i)=>({id:r.id,outcome:i===0?"failure":"success"}))});
test("a planned market missing from both original and current lookup cannot be silently treated as submitted",()=>{
  const key=rows[0].key;
  const policy=[{keys:[key],malls:["SMALL_00116","SMALL_00069"]}];
  for(const stage of ["price","pricedOptions"]) {
    assert.throws(()=>planMarketRows(stage,"scope",policy,[rows[0],rows[1]]),/120122.*누락.*SMALL_00069/);
    assert.throws(()=>planMarketRows(stage,"scope",[...policy,...policy],[rows[0]]),/중복/);
  }
});
test("price transmission requires a matching destination for each planned goods key",()=>{
  const scoped=[{keys:["120122","120123"],malls:["SMALL_00116"]}];
  assert.throws(()=>planMarketRows("price","receipt",scoped,[rows[0],{...rows[1],key:"120123",mall:"SMALL_00069"}]));
  assert.throws(()=>serialCursor({...plan,rows:[]},[]));
});
test("401 linked rows resume at 200, 400, 401 only after the exact preceding 200-row original result",()=>{
  const logs=[];const sizes=[];
  for(let i=0;i<3;i++){
    const {batch,sent}=serialCursor(plan,logs);
    assert.equal(sent,i*200);sizes.push(batch.rows.length);
    const r=receipt(batch);
    assert.throws(()=>validateBatchReceipt(batch,{...r,rows:r.rows.slice(1)}));
    assert.throws(()=>validateBatchReceipt(batch,{...r,rows:[{id:"999",outcome:"success"},...r.rows.slice(1)]}));
    logs.push({type:"serialResult",token:batch.token,receipt:r});
  }
  assert.deepEqual(sizes,[200,200,1]);assert.deepEqual(serialCursor(plan,logs),{batch:null,sent:401,failed:3,owner:undefined});
});
test("duplicate, foreign, omitted goods, changed price targets and a previous stage's receipts are rejected",()=>{
  for(const invalid of [[...rows,rows[0]],[],[{...rows[0],key:"12345"}]])assert.throws(()=>planMarketRows("parent","h",groups,invalid));
  const price=planMarketRows("price","receipt",[{keys:["120122"],malls:["SMALL_00116"]}],[rows[0],{...rows[1],mall:"카페24",label:"카페24"}]);
  assert.deepEqual(price.rows,[rows[0]]);
  assert.equal(plan.fingerprint,planMarketRows("parent","receipt",groups,[...rows].reverse()).fingerprint);
  assert.notEqual(plan.fingerprint,price.fingerprint);
  assert.throws(()=>validateBatchReceipt(stageBatch(price,0),receipt(stageBatch(plan,0))));
  assert.throws(()=>stageBatch(plan,5));
});
