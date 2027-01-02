import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, candidate, live, observation } from './monthly-price-fixtures.mjs';
import { monthlyCostsFromEvidence, monthlyProtectedCosts, monthlyValidateObservation, monthlyMoney, monthlyMonth, buildMonthlyPricePlan, assertMonthlyWritePreimage, verifyMonthlyPricePlan, monthlyLiveProduct, resolveMonthlyPriceGroup, reviewMonthlyLinkedMarketPrices } from '../src/lib/monthlyPriceCore.ts';
import { fixture as settlementFixture } from "./monthly-price-fixtures.mjs";
import { registrationMarketPrice } from "../src/lib/receiptRegistrationPrice.ts";

test("도매5 explicit Shopling group takes precedence over a historical fallback",()=>{
  assert.deepEqual(resolveMonthlyPriceGroup(candidate(),[{prod_group:"실재고 도매5번(도매꾹 땡처리)"}],observation(),"도매1"),{group:null,source:"UNRESOLVED"});
});

test("replacement checks the price saved for its market, exact option and received cost before registering",()=>{
  const c={...candidate(1500),pricingBasis:"RECEIVED_COST"};
  const obs=observation(3900);
  const market=obs.rows[0].mallKey;
  const inspect=(source,rows=live(),fixed=new Map())=>registrationMarketPrice(source,source.productGroup,market,rows,obs,fixed);
  const quoted=inspect(c);
  assert.equal(quoted.write.target.sellPrice,3900);
  assert.equal(quoted.write.target.consumerPrice,7800);
  assert.equal(quoted.matches,false);
  obs.rows[0].consumerPrice=7800;
  assert.equal(inspect(c).matches,true);
  assert.equal(inspect(c,live(),new Map([[c.options[0].barcode,360]])).matches,false);
  assert.throws(()=>inspect(c,[{...live()[0],prod_group:"도매5번"}]));
  assert.throws(()=>inspect({...c,reason:"입고 원가 미확인"}));
});

test("accept the official KT price host redirect only for the exact requested product", () => {
  const observed = observation();
  const pageUrl = observed.pageUrl.replace("https://a.", "https://kt.");
  assert.equal(monthlyValidateObservation({...observed,pageUrl}, "1234567").pageUrl, pageUrl);
  for (const invalid of [pageUrl.replace("1234567","1234568"),pageUrl.replace("kt.shopling.co.kr","kt.shopling.co.kr.example.org"),pageUrl.replace("https:","http:")]) {
    assert.throws(()=>monthlyValidateObservation({...observed,pageUrl:invalid}, "1234567"));
  }
});

test("received cost sets both lower and higher option prices and preserves the wholesale rate", () => {
  const c = { ...candidate(1500), pricingBasis: "RECEIVED_COST" };
  c.options[0].protectedCostKrw = 8500;
  c.options.push({barcode:"ABC1-2",optionId:"12",unitsPerOrder:2,currentCostKrw:2000,protectedCostKrw:9000});
  const rows = [
    {...live(8000)[0],optionName:"색상:화이트"},
    {...live(8000,1000)[0],optId:"12",optPtnOptCd:"ABC1-2",optBarcode:"123456789013",optionName:"색상:블랙"},
  ];
  const plan = buildMonthlyPricePlan(c,rows,observation(8250));
  const [base,mall] = plan.targets;
  assert.deepEqual(base.options.map(o => o.targetFinalSellPrice),[3900,10400]);
  assert.equal(mall.target.sellPrice,3900);
  assert.equal(plan.pricingBasis,"RECEIVED_COST");
  assert.equal(plan.writes.length,3);
  assert.throws(() => buildMonthlyPricePlan(c,rows,observation(8250),{groupResolution:"PRICE_RATIO"}),/GROUP_REQUIRED_FOR_DECREASE/);
  assert.equal(assertMonthlyWritePreimage(plan.writes[0],base.before,[],true),"WRITE");
  assert.throws(() => assertMonthlyWritePreimage(plan.writes[0],{...base.before,sellPrice:8100},[],true),/CURRENT_PRICE_CHANGED/);
  assert.equal(assertMonthlyWritePreimage(plan.writes[1],mall.target,[],true),"ALREADY_APPLIED");
  const afterRows = rows.map((r,i) => ({...r,sale_price:"3900",optAmt:String(i ? 6500 : 0)}));
  const afterMall=observation(3900);
  assert.throws(()=>verifyMonthlyPricePlan(plan,c,afterRows,afterMall),/READBACK_MISMATCH/);
  afterMall.rows[0].consumerPrice=7800;
  assert.equal(verifyMonthlyPricePlan(plan,c,afterRows,afterMall),true);
});

test("verified 1688 settlement sends the same fee-inclusive landed cost to price review", () => {
  const { draft, close, receiptRows } = settlementFixture();
  draft.lines[0].domesticChinaFreightCny = -2;
  draft.paymentFeeMultiplier = 1.008;
  draft.verifiedPayment = { evidenceHash: "proof", paidKrw: 11_040, worldFirstFeeKrw: 88 };
  Object.assign(close, { paymentEvidenceHash: "proof", actual1688PaymentKrw: 11_040,
    orderPaymentCostKrw: 11_128, actualTotalOutflowKrw: 12_278,
    actualMultiplier: Math.round((12_278 / 11_128) * 10_000) / 10_000 });
  assert.equal(monthlyCostsFromEvidence({ draft, close, receiptRows })[0].unitCostKrw, 1_228);
  assert.throws(() => monthlyCostsFromEvidence({ draft, close: { ...close, paymentEvidenceHash: "wrong" }, receiptRows }), /MONTHLY_PRICE_CLOSED_COST_CONFLICT/);
});

test('September missing cache: durable receipt plus matching freight close reconstructs only arrival cost', () => {
  const input = fixture(), before = structuredClone(input);
  const cost = monthlyCostsFromEvidence(input);
  assert.equal(cost[0].unitCostKrw, 1495); assert.equal(cost[0].quantity, 10);
  assert.equal(cost[0].provenance, 'CONFIRMED_RECEIPT_AND_CLOSED_COST'); assert.deepEqual(input, before);
  assert.equal('inventoryQuantity' in cost[0], false);
});
test('August-style receipt without captured cost can use verified immutable paid-order + close evidence', () => {
  const input = fixture(); delete input.receiptRows[0].result_snapshot.receiptCost;
  assert.equal(monthlyCostsFromEvidence(input)[0].unitCostKrw, 1495);
});
for (const [name, mutate, code] of [
  ['missing final close', x => delete x.close.closedAt, /FINAL_COST/],
  ['post-close draft change', x => x.draft.savedAt='2026-09-12T00:00:00Z', /CLOSED_DRAFT_CHANGED/],
  ['wrong close totals', x => x.close.productPurchaseCostKrw++, /CLOSED_DRAFT_CHANGED/],
  ['wrong close multiplier', x => x.close.actualMultiplier=1.45, /CLOSED_COST_CONFLICT/],
  ['invented month', x => x.receiptRows[0].result_snapshot.cycleMonth='2026-08', /IDENTITY_CONFLICT/],
  ['payload other draft', x => x.receiptRows[0].input_snapshot.payload.draftId='other', /IDENTITY_CONFLICT/],
  ['duplicate receipt', x => x.receiptRows.push(structuredClone(x.receiptRows[0])), /RECEIPT_DUPLICATE/],
  ['partially received', x => { x.receiptRows[0].result_snapshot.receivedNow=9; x.receiptRows[0].input_snapshot.payload.receivedNow=9; delete x.receiptRows[0].result_snapshot.receiptCost; }, /RECEIPT_INCOMPLETE/],
  ['captured receipt identity mismatch', x => x.receiptRows[0].result_snapshot.receiptCost.barcode='ZZZ9-9', /CAPTURED_COST_CONFLICT/],
  ['unknown cost never defaults to zero', x => delete x.draft.lines[0].unitPriceCny, /COST_INPUT_MISSING/],
  ['malformed receipt UUID', x => { x.receiptRows[0].result_snapshot.receiptId='-'.repeat(36); x.receiptRows[0].input_snapshot.payload.receiptId='-'.repeat(36); }, /IDENTITY_CONFLICT/],
]) test(`receipt protection: ${name}`, () => { const x=fixture(); mutate(x); assert.throws(() => monthlyCostsFromEvidence(x), code); });
test('verified paid-order + final close rebases a stale provisional receipt unit cost', () => {
  const x=fixture();
  x.receiptRows[0].result_snapshot.receiptCost.unitCostKrw=999;
  const result=monthlyCostsFromEvidence(x);
  assert.equal(result[0].unitCostKrw,1495);
  assert.notEqual(result[0].unitCostKrw,999);
});
test('mixed legacy stock: high verified historical cost retained, not weighted using unknown quantities', () => {
  const c=monthlyCostsFromEvidence(fixture()); c[0].unitCostKrw=900;
  const history=[{...c[0],unitCostKrw:1200,quantity:1},{...c[0],unitCostKrw:99999,provenance:'ESTIMATED'}];
  assert.equal(monthlyProtectedCosts(c,history).get('ABC1-1'),1200);
});
test('base increase preserves independently higher channel price and display original purchase/list prices', () => {
  const plan=buildMonthlyPricePlan(candidate(),live(1000),observation(99000));
  assert.equal(plan.writes.length,1); assert.equal(plan.writes[0].mallKey,null);
  assert.equal(plan.targets.find(x=>x.mallKey)?.target.sellPrice,99000);
  assert.equal(plan.writes[0].target.purchasePrice,321); assert.equal(plan.writes[0].target.consumerPrice,6543);
  assert.equal(plan.optionChangeCount,0); assert.equal(plan.protectedDecreaseCount,1);
});
test('legacy zero mall price bootstraps calculated mall price instead of excluding the product', () => {
  const zero=observation(0);
  const plan=buildMonthlyPricePlan(candidate(),live(1000),zero);
  const mall=plan.targets.find(x=>x.mallKey==='SMALL_00069');
  assert.equal(mall.before.sellPrice,0);
  assert.ok(mall.target.sellPrice>0);
  assert.ok(plan.writes.some(x=>x.mallKey==='SMALL_00069'));
  assert.equal(assertMonthlyWritePreimage(mall,{...mall.before}),'WRITE');
});

test('source writes are always base then mall then option when all three are needed', () => {
  const c=candidate();
  c.options.push({barcode:'ABC1-2',optionId:'12',unitsPerOrder:1,currentCostKrw:2500,protectedCostKrw:2500});
  const rows=[
    {...live(1000,0)[0],optionName:'색상:화이트'},
    {...live(1000,1000)[0],optId:'12',optPtnOptCd:'ABC1-2',optBarcode:'123456789013',optionName:'색상:블랙'},
  ];
  const plan=buildMonthlyPricePlan(c,rows,observation(0));
  assert.deepEqual(plan.writes.map(row=>row.kind),['BASE_PRICE','MALL_PRICE','OPTION_PRICE']);
});

test('sold-out product plans selling-before-price and optional restore metadata', () => {
  const sold=live().map(row=>({...row,sale_status:'C'}));
  const keepSelling=buildMonthlyPricePlan(candidate(),sold,observation());
  assert.deepEqual(keepSelling.saleStatusTransition,{before:'C',target:'B',restoreAfterTransmission:false});
  const restore=buildMonthlyPricePlan(candidate(),sold,observation(),{restoreSaleStatusAfterTransmission:true});
  assert.deepEqual(restore.saleStatusTransition,{before:'C',target:'B',restoreAfterTransmission:true});
  assert.equal(buildMonthlyPricePlan(candidate(),live(),observation()).saleStatusTransition,null);
});
test('missing current registry never treats stale candidate snapshot group as exact', () => {
  const stale={...candidate(),productGroup:'도매4'};
  const resolved=resolveMonthlyPriceGroup(stale,live(3900),observation(3900),null);
  assert.deepEqual(resolved,{group:'도매1',source:'MALL_FAMILY'});
});

test('legacy product family uses channel evidence before price and falls back only outside the overlap band', () => {
  const legacy={...candidate(),productGroup:''};
  const wholesale=resolveMonthlyPriceGroup(legacy,live(3900),observation(3900),null);
  assert.deepEqual(wholesale,{group:'도매1',source:'MALL_FAMILY'});

  const retailObservation={...observation(3900),rows:[{...observation(3900).rows[0],mallKey:'SMALL_00012'}]};
  const retail=resolveMonthlyPriceGroup(legacy,live(3900),retailObservation,null);
  assert.deepEqual(retail,{group:'소매1',source:'MALL_FAMILY'});

  const unknownMall={...observation(3000),rows:[{...observation(3000).rows[0],mallKey:'SMALL_00999'}]};
  assert.deepEqual(resolveMonthlyPriceGroup(legacy,live(3000),unknownMall,null),{group:'도매1',source:'PRICE_RATIO'});
  assert.deepEqual(resolveMonthlyPriceGroup(legacy,live(4200),unknownMall,null),{group:'소매1',source:'PRICE_RATIO'});
  assert.deepEqual(resolveMonthlyPriceGroup(legacy,live(3900),unknownMall,null),{group:null,source:'UNRESOLVED'});
});

test('inferred family scopes mall writes to observed connected channels only', () => {
  const legacy={...candidate(),productGroup:'도매1'};
  const observed=observation(1000);
  const plan=buildMonthlyPricePlan(legacy,live(1000),observed,{restrictMallKeys:observed.rows.map(row=>row.mallKey)});
  assert.equal(plan.targets.filter(row=>row.mallKey).length,1);
  assert.equal(plan.targets.find(row=>row.mallKey)?.mallKey,'SMALL_00069');
});

test("과거 도매창고 연동이 남아도 신규 등록가와 월 가격 변경은 운영 중인 마켓에만 허용한다", () => {
  const c = { ...candidate(1500), productGroup: "도매1", pricingBasis: "RECEIVED_COST" };
  const obs = observation(1000);
  const closed = "SMALL_00071";
  obs.rows.push({ ...obs.rows[0], mallKey: closed });
  const plan = buildMonthlyPricePlan(c, live(), obs, { restrictMallKeys: obs.rows.map(row => row.mallKey) });
  for (const rows of [plan.targets, plan.writes]) {
    assert.deepEqual(rows.filter(row => row.mallKey).map(row => row.mallKey), ["SMALL_00069"]);
  }
  const price = market => registrationMarketPrice(c, c.productGroup, market, live(), obs, new Map());
  assert.equal(price("SMALL_00069").write.target.sellPrice, 3000);
  assert.throws(() => price(closed), /등록 그룹에 해당 마켓의 가격정책이 없습니다/);
});

test('unknown or low cost cannot produce automatic markdown', () => {
  assert.equal(buildMonthlyPricePlan(candidate(500),live(99999),observation(99999)).writes.length,0);
  assert.throws(()=>buildMonthlyPricePlan({...candidate(),reason:'MONTHLY_PRICE_CONFIRMED_COST_REQUIRED'},live(),observation()),/CONFIRMED_COST_REQUIRED/);
  assert.throws(()=>buildMonthlyPricePlan(candidate(0),live(),observation()),/VALUE_INVALID/);
});
test('known nonzero option surcharge is repriced by B-code cost without lowering any option final price', () => {
  const c=candidate();
  c.options.push({barcode:'ABC1-2',optionId:'12',unitsPerOrder:1,currentCostKrw:2500,protectedCostKrw:2500});
  const rows=[
    {...live(1000,0)[0],optionName:'색상:화이트'},
    {...live(1000,1000)[0],optId:'12',optPtnOptCd:'ABC1-2',optBarcode:'123456789013',optionName:'색상:블랙'},
  ];
  const plan=buildMonthlyPricePlan(c,rows,observation(1000));
  const base=plan.targets[0];
  assert.equal(base.target.sellPrice,3900);
  assert.deepEqual(base.options.map(x=>[x.optionId,x.beforeAmount,x.targetAmount,x.beforeFinalSellPrice,x.targetFinalSellPrice]),[
    ['11',0,0,1000,3900],['12',1000,2600,2000,6500],
  ]);
  assert.equal(plan.optionChangeCount,1);
  assert.ok(base.options.every(x=>x.targetFinalSellPrice>=x.beforeFinalSellPrice));
});
test('base increase may reduce an option surcharge only when the final option price does not decrease', () => {
  const c=candidate(2700);
  c.options.push({barcode:'ABC1-2',optionId:'12',unitsPerOrder:1,currentCostKrw:3100,protectedCostKrw:3100});
  const rows=[
    {...live(5000,0)[0],optionName:'색상:화이트'},
    {...live(5000,3000)[0],optId:'12',optPtnOptCd:'ABC1-2',optBarcode:'123456789013',optionName:'색상:블랙'},
  ];
  const plan=buildMonthlyPricePlan(c,rows,observation(99999));
  const option=plan.targets[0].options.find(x=>x.optionId==='12');
  assert.ok(plan.targets[0].target.sellPrice>5000);
  assert.ok(option.targetAmount<3000);
  assert.ok(option.targetFinalSellPrice>=8000);
});
test('option identity, unit count, group and multidimensional option ambiguity fail closed', () => {
  const c=candidate(); c.options[0].unitsPerOrder=0;
  assert.throws(()=>buildMonthlyPricePlan(c,live(),observation()),/VALUE_INVALID/);
  assert.throws(()=>buildMonthlyPricePlan({...candidate(),productGroup:'unknown'},live(),observation()),/GROUP_REQUIRED/);
  assert.throws(()=>buildMonthlyPricePlan(candidate(),[{...live()[0],optPtnOptCd:'WRONG'}],observation()),/OPTION_BARCODE_CONFLICT/);
  assert.throws(()=>buildMonthlyPricePlan(candidate(),[{...live()[0],optionName:'색상:화이트 / 사이즈:M'}],observation()),/MULTI_DIMENSION/);
  assert.throws(()=>buildMonthlyPricePlan(candidate(),[...live(),{...live()[0],optId:'99'}],observation()),/OPTION_SCOPE/);
});
test('missing current channel or conflicting multiple accounts never guessed', () => {
  assert.throws(()=>buildMonthlyPricePlan(candidate(),live(),{...observation(),rows:[]}),/MALL_CURRENT_PRICE/);
  const o=observation(); o.rows.push({...o.rows[0],sellPrice:5000});
  assert.throws(()=>buildMonthlyPricePlan(candidate(),live(),o),/MALL_ACCOUNT_CONFLICT/);
});
test('observation rejects stale, wrong page identity and positional fallback', () => {
  for(const patch of [{observedAt:Date.now()-31000},{goodsKey:'9999999'},{pageUrl:'https://evil.invalid/'},{rows:[{...observation().rows[0],source:'position'}]}]) assert.throws(()=>monthlyValidateObservation({...observation(),...patch},'1234567'));
  assert.equal(monthlyValidateObservation(observation(),'1234567').rows.length,1);
});
test('absolute option target is repeat-safe and external option drift blocks after price stages', () => {
  const c=candidate();
  c.options.push({barcode:'ABC1-2',optionId:'12',unitsPerOrder:1,currentCostKrw:2500,protectedCostKrw:2500});
  const rows=[
    {...live(1000,0)[0],optionName:'색상:화이트'},
    {...live(1000,1000)[0],optId:'12',optPtnOptCd:'ABC1-2',optBarcode:'123456789013',optionName:'색상:블랙'},
  ];
  const p=buildMonthlyPricePlan(c,rows,observation());
  const w=p.writes.find(row=>row.kind==='OPTION_PRICE');
  assert.ok(w);
  const beforeRows=[
    {...rows[0],sale_price:String(w.before.sellPrice),optAmt:String(w.options[0].beforeAmount)},
    {...rows[1],sale_price:String(w.before.sellPrice),optAmt:String(w.options[1].beforeAmount)},
  ];
  const before=monthlyLiveProduct(c,beforeRows);
  assert.equal(assertMonthlyWritePreimage(w,before.prices,before.options),'WRITE');
  const targetRows=[
    {...beforeRows[0],optAmt:String(w.options[0].targetAmount)},
    {...beforeRows[1],optAmt:String(w.options[1].targetAmount)},
  ];
  const after=monthlyLiveProduct(c,targetRows);
  assert.equal(assertMonthlyWritePreimage(w,after.prices,after.options),'ALREADY_APPLIED');
  const driftRows=[...beforeRows.map(row=>({...row}))];driftRows[1].optAmt=String(Number(driftRows[1].optAmt)+100);
  const drift=monthlyLiveProduct(c,driftRows);
  assert.throws(()=>assertMonthlyWritePreimage(w,drift.prices,drift.options),/CURRENT_PRICE_CHANGED/);
});
test('positive readback requires base, options and every connected channel target, not an API ACK', () => {
  const p=buildMonthlyPricePlan(candidate(),live(),observation());
  assert.throws(()=>verifyMonthlyPricePlan(p,candidate(),live(),observation()),/READBACK_MISMATCH/);
  const b=p.targets.find(x=>x.mallKey===null),m=p.targets.find(x=>x.mallKey);
  assert.equal(verifyMonthlyPricePlan(p,candidate(),live(b.target.sellPrice,b.options[0].targetAmount),observation(m.target.sellPrice)),true);
  assert.throws(()=>verifyMonthlyPricePlan(p,candidate(),live(b.target.sellPrice,b.options[0].targetAmount+10),observation(m.target.sellPrice)),/OPTION_READBACK_MISMATCH/);
  assert.doesNotThrow(()=>monthlyLiveProduct(candidate(),[{...live()[0],sale_status:'C'}]));
  assert.throws(()=>monthlyLiveProduct(candidate(),[{...live()[0],sale_status:'D'}]),/INACTIVE_LISTING/);
});
test('boundary validation: zero, missing, booleans, decimals, infinite, malformed month', () => {
  for(const v of [null,undefined,'',false,0,-1,0.5,Infinity,100000001]) assert.throws(()=>monthlyMoney(v));
  assert.equal(monthlyMoney(0,true),0);
  for(const m of ['2026-00','2026-13','2026-9',null]) assert.throws(()=>monthlyMonth(m));
});
test('deterministic 1000-case property: no base/channel/option final decrease and no ancillary-cost rewrite', () => {
  let seed=19; const rng=()=>{seed=(seed*1664525+1013904223)>>>0;return seed;};
  for(let i=0;i<1000;i++) {
    const beforeBase=1+rng()%50000,beforeAmount=rng()%20000;
    const p=buildMonthlyPricePlan(candidate(1+rng()%20000),live(beforeBase,beforeAmount),observation(1+rng()%70000));
    for(const t of p.targets) {assert.ok(t.target.sellPrice>=t.before.sellPrice); assert.equal(t.target.purchasePrice,t.before.purchasePrice); assert.equal(t.target.consumerPrice,t.before.consumerPrice);}
    for(const o of p.targets[0].options) assert.ok(o.targetFinalSellPrice>=o.beforeFinalSellPrice);
  }
});


test('linked-market review verifies selling prices, ignores deleted duplicates, and isolates mismatches', () => {
  const p=buildMonthlyPricePlan(candidate(),live(1000),observation(1000));
  const mall=p.targets.find(row=>row.mallKey==='SMALL_00069');
  assert.ok(mall);
  const market=(status,sellPrice,code)=>({mallKey:'SMALL_00069',status,mallProductCode:code,mallProductName:'fixture mall',sellPrice,source:'registered_shop_table'});
  const matched=monthlyValidateObservation({...observation(mall.target.sellPrice),marketPageUrl:'https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=modify&prod_id=1234567',marketObservedAt:Date.now(),marketEvidence:'REGISTERED_SHOP_TABLE',marketRows:[
    market('삭제',99999,'OLD-1'),
    market('판매중',mall.target.sellPrice,'LIVE-1'),
  ],observedAt:Date.now()},'1234567');
  const ok=reviewMonthlyLinkedMarketPrices(p,matched);
  assert.equal(ok.state,'MATCHED');
  assert.deepEqual(ok.matchedMallKeys,['SMALL_00069']);
  assert.equal(ok.sellingMallCount,1);

  const mismatch=monthlyValidateObservation({...observation(mall.target.sellPrice),marketPageUrl:'https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=modify&prod_id=1234567',marketObservedAt:Date.now(),marketEvidence:'REGISTERED_SHOP_TABLE',marketRows:[
    market('판매중',mall.target.sellPrice-100,'LIVE-1'),
  ],observedAt:Date.now()},'1234567');
  const bad=reviewMonthlyLinkedMarketPrices(p,mismatch);
  assert.equal(bad.state,'MISMATCH');
  assert.deepEqual(bad.mismatchMallKeys,['SMALL_00069']);
  assert.equal(bad.mismatches[0].targetSellPrice,mall.target.sellPrice);
  assert.deepEqual(bad.mismatches[0].currentSellPrices,[mall.target.sellPrice-100]);
});

test('linked-market review treats confirmed inactive listings as non-resend and missing evidence as uncertain', () => {
  const p=buildMonthlyPricePlan(candidate(),live(1000),observation(1000));
  const deleted=monthlyValidateObservation({...observation(),marketPageUrl:'https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=modify&prod_id=1234567',marketObservedAt:Date.now(),marketEvidence:'REGISTERED_SHOP_TABLE',marketRows:[{
    mallKey:'SMALL_00069',status:'삭제',mallProductCode:'OLD-1',mallProductName:'fixture mall',sellPrice:1000,source:'registered_shop_table',
  }],observedAt:Date.now()},'1234567');
  const inactive=reviewMonthlyLinkedMarketPrices(p,deleted);
  assert.equal(inactive.state,'MATCHED');
  assert.deepEqual(inactive.inactiveMallKeys,['SMALL_00069']);

  const missing=monthlyValidateObservation({...observation(),marketPageUrl:'https://a.shopling.co.kr/prod/prodShopInfo.phtml?mode=modify&prod_id=1234567',marketObservedAt:Date.now(),marketEvidence:'REGISTERED_SHOP_TABLE',marketRows:[],observedAt:Date.now()},'1234567');
  const uncertain=reviewMonthlyLinkedMarketPrices(p,missing);
  assert.equal(uncertain.state,'UNCERTAIN');
  assert.deepEqual(uncertain.unresolvedMallKeys,['SMALL_00069']);
});


test('registered-market evidence must come from a separate Shopling view, never the price-setting page', () => {
  const base=observation();
  assert.throws(()=>monthlyValidateObservation({
    ...base,
    observedAt:Date.now(),
    marketPageUrl:base.pageUrl,
    marketObservedAt:Date.now(),
    marketEvidence:'REGISTERED_SHOP_TABLE',
    marketRows:[{mallKey:'SMALL_00069',status:'판매중',mallProductCode:'LIVE-1',mallProductName:'fixture',sellPrice:1000,source:'registered_shop_table'}],
  },'1234567'),/MONTHLY_PRICE_MARKET_BROWSER_EVIDENCE_STALE/);
});
