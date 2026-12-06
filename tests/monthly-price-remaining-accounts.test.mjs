import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { remainingReview } from "../src/lib/receiptUniverseRemaining.ts";
import { shoplingCatalogMarkets } from "../src/lib/receiptUniverseMallCatalog.ts";
import { publicOfferObservation,marketProductUrl } from "../src/lib/receiptUniverseMarketOffer.ts";

const side={id:"3375795",key:"120601",mall:"SMALL_00191",account:"andy8010@naver.com",code:"604644117948779"};
const row=(link,overrides={})=>({link,market:"도매꾹",name:"상품",codes:["BBA7-1"],group:"도매1",base:900,target:1330,pack:1,onSale:true,
  parent:"일치",price:"인상 필요",options:"해당 없음",reason:"", details:[{barcode:"BBA7-1",optionId:"18",name:"단품",cost:664,units:1,offer:1330}], ...overrides});
test("사이드미러 120601 TEMU is discovered independently of retail pricing and never written without policy",()=>{
  assert.equal(shoplingCatalogMarkets[side.mall],"TEMU");
  assert.match(readFileSync(new URL("../src/lib/receiptUniverseMarkets.ts",import.meta.url),"utf8"),/Object.keys\(shoplingCatalogMarkets\)/);
  const unpriced=row(side,{target:null,base:null,price:"확인 필요",parent:"확인 필요"});
  const review=remainingReview(["120601","200"],[],[unpriced],[]);
  assert.deepEqual(review.missing,["200"]);assert.equal(review.entries[0].kind,"정책 확인");
});
test("waiting goods and peers of an already processed product remain separate; a lost receipt cannot authorize a duplicate",()=>{
  const a=row({...side,key:"101",id:"1"}),b=row({...side,key:"101",id:"2",code:"2"}),c=row({...side,key:"102",id:"3",code:"3"});
  const job={input_snapshot:{rows:[a]},result_snapshot:{index:0,outcomes:[]}};
  const partial=remainingReview(["101","102"],["101","102"],[a,b,c],[job],job);
  assert.deepEqual(partial.keys,["102"]);assert.equal(partial.siblingLinks,1);assert.equal(partial.entries[0].kind,"확정 변경");
  const full=remainingReview(["101","102"],["100","101","102"],[a,b,c],[job],job,"cycle");
  assert.equal(full.entries[0].kind,"판매처 확인");assert.deepEqual(full.entries.slice(1).map(e=>e.kind),["확정 변경","확정 변경"]);
  assert.deepEqual(full.missing,["100"]);
  const unknown=row(c.link,{options:"확인 필요"});assert.notEqual(remainingReview([],["102"],[unknown],[]).entries[0].kind,"확정 변경");
});
test("identical-policy resend requires both a confirmed prior attempt and a later market comparison",()=>{
  const r=row(side);const job={input_snapshot:{rows:[r]},result_snapshot:{index:1,outcomes:[{id:side.id,result:"반영 확인",marketChecked:true}]},finished_at:"2026-12-05T00:00:00Z"};
  const result=(target,at)=>remainingReview([],["120601"],[target],[job],undefined,"cycle",at).entries[0].kind;
  assert.equal(result(r,"2026-12-05T00:00:01Z"),"확정 변경");
  assert.equal(result(r,"2026-12-04T23:59:59Z"),"판매처 확인");
  assert.equal(result({...r,group:"도매2"},"2026-12-06T00:00:00Z"),"판매처 확인");
});
test("TEMU offer binds seller and item; minimum quantity cannot establish pack size",()=>{
  const url=marketProductUrl(side);
  const product={"@type":"Product",sku:side.code,offers:{"@type":"Offer",priceCurrency:"KRW",price:1920,seller:{identifier:side.account},availability:"InStock",eligibleQuantity:{minValue:1}}};
  const observe=p=>publicOfferObservation(side,'<script type="application/ld+json">'+JSON.stringify(p)+'</script>',url,new Date().toISOString());
  assert.equal(observe(product).pack,undefined);
  assert.equal(observe({...product,additionalProperty:{"@type":"PropertyValue",name:"판매 구성 수량",value:"2"}}).pack,2);
  assert.equal(observe({...product,offers:{...product.offers,seller:{identifier:"another"}}}).state,"unavailable");
});
