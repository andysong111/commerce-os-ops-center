import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { remainingReview } from "../src/lib/receiptUniverseRemaining.ts";
import { shoplingCatalogMarkets } from "../src/lib/receiptUniverseMallCatalog.ts";
import { publicOfferObservation,marketProductUrl } from "../src/lib/receiptUniverseMarketOffer.ts";
import { correctionRow } from "../src/lib/receiptUniverseCorrections.ts";
import { receiptCatalogHits } from "../src/lib/receiptUniverseCore.ts";
import { receiptLinkScope } from "../src/lib/receiptMarketUsage.ts";
import { storefrontWork } from "../src/lib/receiptUniverseCoverage.ts";
import { readReceiptStorefront } from "../src/lib/receiptMarketObservation.ts";
import { inspectStoredProduct } from "../src/lib/receiptCorrectionPreview.ts";
import { correctionDecision, policyMarketResult } from "../src/lib/receiptCorrectionExecution.ts";

const side={id:"3375795",key:"120601",mall:"SMALL_00191",account:"andy8010@naver.com",code:"604644117948779"};
const row=(link,overrides={})=>({link,market:"도매꾹",name:"상품",codes:["BBA7-1"],group:"도매1",base:900,target:1330,pack:1,onSale:true,
  parent:"일치",price:"인상 필요",options:"해당 없음",reason:"", details:[{barcode:"BBA7-1",optionId:"18",name:"단품",cost:664,units:1,offer:1330}], ...overrides});
test("사이드미러 120601 TEMU is discovered independently of retail pricing and never written without policy",()=>{
  assert.equal(shoplingCatalogMarkets[side.mall],"TEMU");
  assert.match(readFileSync(new URL("../src/lib/receiptUniverseMarkets.ts",import.meta.url),"utf8"),/Object.keys\(shoplingCatalogMarkets\)/);
  const unpriced=row(side,{target:null,base:null,price:"확인 필요",parent:"확인 필요"});
  const review=remainingReview(["120601","200"],[],[unpriced],[]);
  assert.deepEqual(review.missing,["200"]);assert.equal(review.entries[0].kind,"제외");
});
test("an unused TEMU-only linkage stays discoverable and never triggers storefront reads or a policy correction",async()=>{
  const active={...side,mall:"SMALL_00069",id:"2",account:"andy8010"};
  const other={...side,key:"120602",id:"3"};
  const grouped=receiptLinkScope([side,active,other]);
  assert.deepEqual(grouped.active,[active]);assert.deepEqual([...grouped.unusedOnly],["120602"]);
  assert.deepEqual(storefrontWork([side],new Map()).queues,[]);
  assert.match((await readReceiptStorefront(side)).reason,/운영 제외/);
  const r=correctionRow({link:side,hits:[],skus:new Map(),multi:true,fixed:new Set()});
  assert.deepEqual([r.parent,r.options,r.price],["제외","제외","제외"]);
  assert.equal(remainingReview([side.key],[],[row(side)],[]).entries[0].kind,"제외");
});
test("waiting goods and peers of an already processed product remain separate; a lost receipt cannot authorize a duplicate",()=>{
  const operating={...side,mall:"SMALL_00069"};
  const a=row({...operating,key:"101",id:"1"}),b=row({...operating,key:"101",id:"2",code:"2"}),c=row({...operating,key:"102",id:"3",code:"3"});
  const job={input_snapshot:{rows:[a]},result_snapshot:{index:0,outcomes:[]}};
  const partial=remainingReview(["101","102"],["101","102"],[a,b,c],[job],job);
  assert.deepEqual(partial.keys,["102"]);assert.equal(partial.siblingLinks,1);assert.equal(partial.entries[0].kind,"확정 변경");
  const full=remainingReview(["101","102"],["100","101","102"],[a,b,c],[job],job,"cycle");
  assert.equal(full.entries[0].kind,"판매처 확인");assert.deepEqual(full.entries.slice(1).map(e=>e.kind),["확정 변경","확정 변경"]);
  assert.deepEqual(full.missing,["100"]);
  const unknown=row(c.link,{options:"확인 필요"});assert.notEqual(remainingReview([],["102"],[unknown],[]).entries[0].kind,"확정 변경");
});
test("identical-policy resend requires both a confirmed prior attempt and a later market comparison",()=>{
  const r=row({...side,mall:"SMALL_00069"});const job={input_snapshot:{rows:[r]},result_snapshot:{index:1,outcomes:[{id:side.id,result:"반영 확인",marketChecked:true}]},finished_at:"2026-12-05T00:00:00Z"};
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
test("BAB5-1 exact five motifs share price and only leaf can resume; price-only preserves tropical on the live listing",()=>{
  const link={key:"117400",id:"3359349",account:"andy8010",mall:"SMALL_00069",code:"50839073"};
  const names=["해피토끼","헬로토끼","나뭇잎","아이러브유","트로피칼"];
  const variants=names.map((name,i)=>({goods_key:link.key,prod_group:"도매1번",sale_status:"B",optId:String(27080549+i),
    optionName:"모양: "+name,optStatus:i===2?"B":"C",optAmt:"0",optPtnOptCd:"BAB5-1"}));
  const offers=names.map((name,i)=>({name,surcharge:0,available:i===2||i===4}));
  const actual={state:"observed",link,base:4400,pack:1,onSale:true,options:offers};
  const input={link,hits:receiptCatalogHits(["BAB5-1"],variants),multi:true,inconsistent:false,observed:actual,deferred:"",fixed:new Set(),
    skus:new Map([["BAB5-1",{cost:2527,name:"물통커버",optionName:"나뭇잎"}]]),
    candidate:{goodsKey:link.key,pricingBasis:"RECEIVED_COST",productGroup:"도매1",options:variants.map(p=>({optionId:p.optId,barcode:"BAB5-1",unitsPerOrder:1}))}};
  const r=correctionRow(input);
  assert.equal(r.target,5060);assert.equal(r.options,"일치");
  assert.equal(remainingReview([link.key],[],[r],[]).entries[0].kind,"확정 변경");
  const price={goodsKey:link.key,pageUrl:"https://kt.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id="+link.key,
    observedAt:Date.now(),rows:[{source:"header",mallKey:link.mall,sellPrice:4400,consumerPrice:8800,purchasePrice:2527}]};
  const saved=inspectStoredProduct(r,variants,[link]);
  const d=correctionDecision(r,saved,price,actual);
  assert.deepEqual(d.edits.map(e=>e.kind),["price"]);assert.deepEqual(d.stages,["price"]);
  assert.equal(policyMarketResult(r,{...actual,base:r.target}),null);
  const changed={...actual,base:r.target,options:offers.map(o=>({...o,available:o.name==="나뭇잎"}))};
  assert.ok(policyMarketResult(r,changed));
  assert.throws(()=>correctionDecision(r,saved,price,changed),/다른 무늬/);
  const onlyLeaf={...actual,options:offers.map(o=>({...o,available:false}))};
  const off=variants.map(p=>({...p,optStatus:"C"}));
  const leafRow=correctionRow({...input,hits:receiptCatalogHits(["BAB5-1"],off),observed:onlyLeaf});
  const resume=correctionDecision(leafRow,inspectStoredProduct(leafRow,off,[link]),price,onlyLeaf);
  assert.deepEqual(resume.edits.filter(e=>e.kind==="option").map(e=>[e.id,e.status]),[["27080551","B"]]);
  assert.deepEqual(resume.stages,["options","price"]);
  for (const bad of [{...input,observed:{...actual,options:offers.slice(1)}},{...input,link:{...link,id:"1"}}]) {
    const held=correctionRow(bad);assert.notEqual(remainingReview([link.key],[],[held],[]).entries[0].kind,"확정 변경");
  }
  assert.ok(inspectStoredProduct(r,variants.map((p,i)=>i? p:{...p,optionName:"나뭇잎"}),[link]).reason);
});
