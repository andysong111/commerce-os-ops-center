import assert from "node:assert/strict";
import test from "node:test";
import {manualProgress,receiptScope} from "../src/lib/receiptManualFlow.ts";

const scope=receiptScope("nov",[{barcode:"B1",receiptId:"r1",receivedAt:1,quantity:3}]);
const rows=[{type:"indexed",scope,barcode:"B1",products:[{key:"10001",multi:true},{key:"10002",multi:false}]},
  ...["10001","10002"].map(key=>({type:"saved",scope,barcode:"B1",key}))];
const items=[{goods_key:"10001",state:"VERIFIED",plan:{fingerprint:"v1",targets:[{mallKey:"SMALL_00001"}]}},
  {goods_key:"10002",state:"HELD",fixed_price_codes:["B2"],plan:null}];
const view=(events,prices=items,s=scope)=>manualProgress(s,["B1"],events,prices,true);
const add=(events,type,hash)=>[...events,{scope,type,fingerprint:hash}];

test("November option-first receipt cannot satisfy the post-parent option stage; partial API saves cannot start sending",()=>{
  assert.equal(view(rows.slice(0,2)).next,null);
  const start=view(rows);
  assert.equal(start.next,"parent");
  assert.deepEqual(start.stock.keys,["10001","10002"]);
  assert.deepEqual(start.stock.optionKeys,["10001"]);
  const early=add(add(rows,"판매중 옵션송신 접수",start.stockHash),"options",start.stockHash);
  assert.equal(view(early).next,"parent");
  const parent=add(early,"parent",start.stockHash);
  assert.equal(view(parent).next,"options");
  assert.equal(view(parent).saleReady,false);
  const options=add(parent,"options",view(parent).nextHash);
  assert.equal(view(options).next,"price");
  assert.equal(view(options).saleReady,true);
  assert.deepEqual(view(options).prices.groups,[{malls:["SMALL_00001"],keys:["10001"]}]);
  const price=add(options,"price",start.priceHash);
  assert.equal(view(price).next,"pricedOptions");
  const last=add(price,"pricedOptions",start.priceHash);
  assert.equal(view(last).next,"complete");
  assert.equal(view(last).done,false);
  const closed=add(last,"complete",start.priceHash);
  assert.equal(view(closed).done,true);
  assert.equal(view(closed,[{...items[0],plan:{...items[0].plan,fingerprint:"v2"}},items[1]]).done,false);
  assert.equal(view(closed,items,"other-receipts").done,false);
});
test("single listing skips stock option submission, and unverified prices stay out of copy groups",()=>{
  const single=[{...rows[0],products:[{key:"10002",multi:false}]},rows[2]];
  const status=view(single);
  const parent=add(single,"parent",status.stockHash);
  const waiting=view(parent,[{...items[0],state:"VERIFY_PENDING"}]);
  assert.equal(waiting.saleReady,true);assert.equal(waiting.next,null);
  assert.deepEqual(waiting.prices.groups,[]);
  assert.deepEqual(waiting.prices.held,["10002"]);
});
test("a historical operator confirmation is scoped to exactly the selected receipt",()=>{
  const confirmed=[{scope,type:"externalComplete",fingerprint:view([]).externalHash}];
  assert.equal(view(confirmed).done,true);
  assert.equal(view(confirmed,items,"other").done,false);
});
test("a received goods key missing its price record blocks closing even after price confirmations",()=>{
  const subset=items.slice(0,1);
  let events=rows;
  for(const stage of ["parent","options","price","pricedOptions"]) {
    const p=view(events,subset);
    assert.equal(p.next,stage);
    events=add(events,stage,p.nextHash);
  }
  const p=view(events,subset);
  assert.deepEqual(p.missingKeys,["10002"]);
  assert.equal(p.next,null);
  assert.equal(p.externalReady,false);
  assert.equal(view(add(events,"complete",p.priceHash),subset).done,false);
  assert.equal(view([{...rows[0],products:[]}]).next,null);
});
