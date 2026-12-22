import test from "node:test";
import { needsRemainingReview } from "../src/lib/receiptUniverseRemainingFilters.ts";
import { waitingReviewFromCycle } from "../src/lib/receiptUniverseRemaining.ts";
import { ledgerEvidence } from "../src/lib/receiptUniverseLedger.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { remainingReview, remainingAuditId, remainingBatchId } from "../src/lib/receiptUniverseRemaining.ts";
import { shoplingCatalogMarkets } from "../src/lib/receiptUniverseMallCatalog.ts";
import { publicOfferObservation,marketProductUrl } from "../src/lib/receiptUniverseMarketOffer.ts";
import { correctionRow } from "../src/lib/receiptUniverseCorrections.ts";
import { receiptCatalogHits } from "../src/lib/receiptUniverseCore.ts";
import { receiptLinkScope } from "../src/lib/receiptMarketUsage.ts";
import { storefrontWork } from "../src/lib/receiptUniverseCoverage.ts";
import { readReceiptStorefront } from "../src/lib/receiptMarketObservation.ts";
import { inspectStoredProduct } from "../src/lib/receiptCorrectionPreview.ts";
import { correctionDecision, policyMarketResult } from "../src/lib/receiptCorrectionExecution.ts";
import { receiptMarketAccounts } from "../src/lib/productGroupMarketRegistry.ts";

test("온채널 판매글은 숫자 상품번호로만 열고 기존 SSG 주소는 유지한다", () => {
  assert.equal(marketProductUrl({mall:"SMALL_00177",code:"12210097"}),
    "https://www.onch3.co.kr/dbcenter_renewal/dbcenter_view.html?num=12210097");
  for (const code of ["", "0", "CH-123", "123&num=4", "012345", "111111111111111"]) {
    assert.equal(marketProductUrl({mall:"SMALL_00177", code}), "");
  }
  assert.equal(marketProductUrl({mall:"SMALL_00019",code:"123456"}),
    "https://shinsegaemall.ssg.com/item/itemView.ssg?itemId=123456");
});

test("저장된 차시 대조에서 대기 상품을 한 번 분류하고 반영·제외 계정은 남은 목록에서 뺀다",()=>{
  const row=(key,kind)=>({r:{link:{key}},kind});
  const entries=[row("A","반영 일치"),row("A","정책 확인"),row("A","제외"),row("B","확정 변경"),row("C","판매처 확인")];
  const cycle={keys:["A","B","C","D","E"],missing:["D","E"],entries,siblingLinks:7};
  const view=waitingReviewFromCycle(cycle,["D","B","A"]);
  assert.deepEqual(view,{keys:["A","B","D"],missing:["D"],entries:entries.slice(0,4),siblingLinks:7});
  assert.deepEqual(view.entries.filter(e=>needsRemainingReview(e.kind)),[entries[1],entries[3]]);
  assert.equal(cycle.entries.length,5);
  assert.equal(needsRemainingReview("옵션 연결 확인"),true);
  assert.equal(needsRemainingReview("판매처 확인"),true);
});

const side={id:"3375795",key:"120601",mall:"SMALL_00191",account:"andy8010@naver.com",code:"604644117948779"};
test("카카오 동네일등의 실제 연동을 소매1 정책에만 연결하고 원본 계정과 다른 판매점은 보존한다",()=>{
  const link={key:"110571",id:"3058319",mall:"SMALL_00101",account:"andy8010@naver.com 동네일등",code:"320747005"};
  assert.deepEqual(receiptMarketAccounts(link.mall,link.account).map(a=>a.productGroup),["소매1"]);
  assert.deepEqual(receiptMarketAccounts(link.mall,"andy8010@naver.com 도매일등"),[]);
  assert.deepEqual(receiptMarketAccounts("SMALL_00069",link.account),[]);
  const r=correctionRow({link,hits:[{goodsKey:link.key,barcode:"BBA7-1",optionId:"7",group:"소매1번",parent:"B",proof:"option"}],multi:false,fixed:new Set(),
    skus:new Map([["BBA7-1",{cost:100,optionName:"단품",name:"재봉용품"}]]),candidate:{pricingBasis:"RECEIVED_COST",productGroup:"소매1",options:[{optionId:"7",barcode:"BBA7-1",unitsPerOrder:1}]}});
  assert.equal(r.target,260);assert.deepEqual(r.link,link);
  assert.equal(remainingReview([link.key],[],[r],[]).entries[0].kind,"판매처 확인");
});
const row=(link,overrides={})=>({link,market:"도매꾹",name:"상품",codes:["BBA7-1"],group:"도매1",base:900,target:1330,pack:1,onSale:true,
  parent:"일치",price:"인상 필요",options:"해당 없음",reason:"", details:[{barcode:"BBA7-1",optionId:"18",name:"단품",cost:664,units:1,offer:1330}], ...overrides});
test("완료 묶음은 보존하고 같은 전체 대조에서 새로 확정된 계정만 다음 버튼으로 실행한다",()=>{
  const review=remainingAuditId("nov","cycle"), a=row({...side,mall:"SMALL_00069",id:"1"}),b=row({...side,mall:"SMALL_00069",id:"2"});
  assert.equal(remainingBatchId(review,undefined,[a]),review);
  const next=remainingBatchId(review,review,[a,b]);
  assert.notEqual(next,review);assert.equal(next,remainingBatchId(review,review,[b,a]));
  assert.equal(remainingBatchId(review,next,[]),next);
  assert.notEqual(next,remainingBatchId(review,review,[{...a,target:3000},b]));
  assert.notEqual(next,remainingBatchId(remainingAuditId("nov","waiting"),review,[a,b]));
});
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
  const at="2026-12-06T05:35:00Z";
  const observed={...actual,base:r.target,checkedAt:"2026-12-06T06:21:03.969Z"};
  const outcome={id:link.id,result:"반영 확인",target:5060,marketChecked:true,observed};
  const job={input_snapshot:{rows:[r]},result_snapshot:{index:1,outcomes:[outcome]},finished_at:"2026-12-06T06:23:23.006Z"};
  const review=(jobs,current=r,audit=at)=>remainingReview([], [link.key], [current], jobs, undefined,"cycle",audit).entries[0];
  const verified=review([job]);
  assert.equal(verified.kind,"반영 일치");
  assert.equal(verified.r.base,5060);
  assert.ok(verified.r.details.every(d=>d.current===5060));
  assert.equal(verified.r.details.find(d=>d.name==="해피토끼").available,false);
  for(const change of [
    {marketChecked:false}, {result:"마켓 거절"}, {observed:undefined}, {target:5500},
    {observed:{...observed,link:{...link,account:"other"}}},
    {observed:{...observed,pack:2}}, {observed:{...observed,onSale:false}},
    {observed:{...observed,checkedAt:at}},
    {observed:{...observed,checkedAt:"2026-12-06T06:24:00Z"}},
    {observed:{...observed,options:offers.slice(1)}},
  ]) assert.equal(review([{...job,result_snapshot:{index:1,outcomes:[{...outcome,...change}]}}]).kind,"판매처 확인");
  assert.equal(review([job],{...r,target:5070}).kind,"옵션 연결 확인");
  assert.equal(review([job],r,"2026-12-06T07:00:00Z").kind,"확정 변경");
  const later={...job,finished_at:null,result_snapshot:{index:0,outcomes:[]}};
  assert.equal(review([job,later]).kind,"판매처 확인");
  assert.equal(review([later],verified.r).kind,"판매처 확인");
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
test("11월 대기 원장은 먼저 처리한 상품의 다른 계정까지 포함하고 전체 마감은 별도로 판정한다",()=>{
  const row=(key,id,account,price="일치")=>({link:{key,id,mall:"SMALL_00069",code:id,account},group:"도매1",price,parent:"일치",
    options:"해당 없음",base:500,target:500,onSale:true,pack:1,codes:["B"],details:[{optionId:"1",barcode:"B",cost:250,units:1,offer:500,current:500}]});
  const a=row("110536","1","one"), b=row("110536","2","two"), c=row("110538","3","one");
  const historical={input_snapshot:{rows:[a]},result_snapshot:{index:1,outcomes:[]},finished_at:"2026-12-05T10:00:00Z"};
  const at="2026-12-06T04:00:00Z", review=(rows,range,keys=["110536","110538"])=>remainingReview(["110536"],keys,rows,[historical],historical,range,at);
  assert.deepEqual(review([a,b,c],"waiting").keys,[]);
  assert.deepEqual(review([a,b,c],"ledger").entries.map(e=>e.r.link.id),["1","2"]);
  const proof=(rows,active=false,unlinked=[],keys)=>ledgerEvidence("draft","2026-11","scope","audit",at,["110536"],review(rows,"cycle",keys),active,unlinked);
  const good=proof([a,b,c]);assert.equal(good.matched.length,2);assert.equal(good.complete,true);
  assert.equal(proof([a,b,{...c,onSale:null,parent:"확인 필요"}]).complete,false);
  assert.equal(proof([a,b,c],true).complete,false);assert.equal(proof([a,b,c],false,["B"]).complete,false);
  assert.equal(proof([a,b,c],false,[],["110536","110538","110540"]).complete,false);
  const later=proof([a,{...b,base:null,price:"확인 필요"},c]);
  assert.equal(later.complete,false);assert.equal(later.matched.length,1);assert.notEqual(later.fingerprint,good.fingerprint);
  assert.equal(proof([b,c,a]).fingerprint,good.fingerprint);assert.throws(()=>proof([a,a,c]),/중복/);
});
test("마켓 조회와 전체 대조 종료 사이에 송신한 건은 조회 당시의 가격으로 완료되지 않는다",()=>{
  const r={link:{id:"2",key:"110536",mall:"m",account:"a",code:"c"},group:"도매1",price:"일치",parent:"일치",
    options:"해당 없음",base:500,target:500,pack:1,onSale:true,details:[{barcode:"B",optionId:"1",units:1,cost:250,offer:500,current:500}]};
  const job={input_snapshot:{rows:[r]},result_snapshot:{index:1,outcomes:[{id:"2",result:"확인 필요"}]},finished_at:"2026-12-06T05:00:00Z"};
  const plan=remainingReview(["110536"],["110536"],[r],[job],job,"ledger","2026-12-06T06:00:00Z",new Map([["2","2026-12-06T04:00:00Z"]]));
  assert.equal(plan.entries[0].kind,"판매처 확인");
});

import { appliesToNextReceipt, inSellerAuditWindow, acceptedCyclePrice, sellerEvidenceSummary, sellerOfferBatch, sellerOfferChoice } from "../src/lib/receiptSellerOffers.ts";
import { readSellerOfferCsv, readSellerOptionReferences } from "../src/lib/receiptSellerOfferCsv.ts";
test("욕실 스프레이건의 현재가 승인은 11월 해당 계정 1건에만 적용하고 다음 차시·옵션·판매가 변경은 다시 대조한다",()=>{
  const link={id:"3376953",key:"120983",mall:"SMALL_00069",account:"andy8010",code:"64229509"};
  const draft="nov",scope="scope",month="2026-11";
  const input={link,hits:[{goodsKey:link.key,barcode:"BBB4-3",optionId:"28575678",group:"도매2번",parent:"B",option:"B",proof:"option"}],
    multi:false,inconsistent:false,fixed:new Set(),skus:new Map([["BBB4-3",{cost:719,name:"욕실 스프레이건",optionName:"단품"}]]),
    candidate:{goodsKey:link.key,pricingBasis:"RECEIVED_COST",productGroup:"도매2",options:[{barcode:"BBB4-3",optionId:"28575678",unitsPerOrder:1}]},
    observed:{link,state:"observed",base:1660,pack:1,onSale:true,options:[],checkedAt:"2026-12-06T07:23:51Z"}};
  const r=correctionRow(input), a={draftId:draft,month,scope,link,barcode:"BBB4-3",optionId:"28575678",catalogGroup:"도매2",base:1660,units:1,cost:719,decision:"KEEP_THIS_CYCLE"};
  assert.equal(acceptedCyclePrice(a,r,draft,month,scope),true);
  for(const changed of [{base:1670},{parent:"확인 필요"},{options:"수정 필요"},{link:{...link,account:"buzz1237"}}]) assert.equal(acceptedCyclePrice(a,{...r,...changed},draft,month,scope),false);
  assert.equal(acceptedCyclePrice(a,r,draft,"2026-12",scope),false);
  const p=remainingReview([link.key],[link.key],[r],[],undefined,"cycle",input.observed.checkedAt,new Map(),{draft,month,scope,records:[a]});
  assert.equal(p.entries[0].kind,"이번 차시 정상");assert.equal(needsRemainingReview(p.entries[0].kind),false);
  const ledger=ledgerEvidence(draft,month,scope,"audit",input.observed.checkedAt,[link.key],p,false,[]);
  assert.equal(ledger.accepted.length,1);assert.equal(ledger.matched.length,0);assert.equal(ledger.review,0);
  const agreed="2026-12-06T11:00:00Z",next=Date.parse("2026-12-07T00:00:00Z");
  assert.equal(appliesToNextReceipt(a,agreed,"another-nov-draft",month,next),true);
  assert.equal(appliesToNextReceipt(a,agreed,draft,month,next),false);
  assert.equal(appliesToNextReceipt(a,agreed,"older-draft",month,Date.parse(agreed)-1),false);
  const future=correctionRow({...input,accountPolicy:"도매1"});assert.equal(future.target,1440);assert.equal(future.catalogGroup,"도매2");
  const held=remainingReview([link.key],[],[{...future,sharedAccountPrice:true}],[]);
  assert.equal(held.entries[0].kind,"정책 확인");
});
test("판매자 옵션 자료는 미처리 계정과 옵션번호에만 연결하고 이전 구매가로 현재 가격을 확정하지 않는다",()=>{
  const link={key:"112838",id:"3251440",mall:"SMALL_00069",account:"everysale999",code:"44068148"};
  const r={link,market:"도매꾹",base:null,details:[{optionId:"opt1",barcode:"BDE1-1"}]};
  const pending=new Map([[link.id,r]]),header="샵플링상품코드,연동번호,마켓,계정,마켓상품코드,재조회 시각(KST),구매페이지 확인 결과,기본가(원),판매단위,상품 구매 가능,옵션별 추가금·구매 가능 여부";
  const line="112838,3251440,도매꾹,everysale999,44068148,2026. 12. 6. 오후 4:26:59,구매페이지 조회됨,9500,1,가능,블랙/40cm / 0원 / 가능 | 화이트/40cm / 100원 / 불가";
  const now=Date.parse("2026-12-07T00:00:00Z"),parse=(line,scope=pending)=>readSellerOfferCsv(header+"\n"+line,scope,now);
  const [o]=parse(line);assert.equal(o.checkedAt,"2026-12-06T07:26:59.000Z");assert.equal(o.options[1].surcharge,100);
  assert.equal(parse(line,new Map()).length,0);assert.throws(()=>parse(line.replace(link.account,"wrong")));
  assert.throws(()=>parse(line.replace("2026.","2027.")));assert.throws(()=>parse(line.replace(" / 0원"," / ?원")));
  const failed=parse(line.replace("구매페이지 조회됨","상품별 단일 구매가 확인 필요").replace("4:26:59","4:27:00"))[0];
  assert.equal(sellerOfferChoice(o,failed).state,"unavailable");
  assert.equal(inSellerAuditWindow({...o,checkedAt:"2020-01-01T00:00:00Z"},o.checkedAt),false);
  assert.equal(sellerOfferChoice(o,{...o,base:1}).state,"unavailable");
  assert.equal(sellerOfferChoice(o,{...o,base:1,checkedAt:"2026-12-04T00:00:00Z"}),o);
  const second={...o,link:{...link,id:"2"}};
  assert.equal(sellerOfferBatch("d","m","s","a",[o,second]),sellerOfferBatch("d","m","s","a",[second,o]));
  const hist="샵플링 상품번호,연동번호,마켓,계정,마켓 상품번호,입고 B코드,옵션번호,마켓 조회시각,점검 당시 마켓 옵션포함 가격\n112838,3251440,도매꾹,everysale999,44068148,BDE1-1,opt1,2026-12-04T11:00:00+09:00,9000";
  const prior=readSellerOptionReferences(hist,pending,now);assert.equal(prior[0].price,9000);
  assert.equal(readSellerOptionReferences(hist.replace("opt1","opt2"),pending,now).length,0);
  const counts=sellerEvidenceSummary([{kind:"판매처 확인",r:{...r,sellerHistory:prior}},{kind:"반영 일치",r}]);
  assert.equal(counts.ready,0);assert.equal(counts.historicalOnly,1);assert.equal(counts.matched,1);
});

