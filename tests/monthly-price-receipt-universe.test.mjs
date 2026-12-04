import test from "node:test";
import assert from "node:assert/strict";
import {
  receiptCatalogHits,
  reconcileReceiptUniverse,
  receiptAuditReasons,
} from "../src/lib/receiptUniverseCore.ts";
import {
  domeObservation,
  matchStorefront,
} from "../src/lib/receiptMarketObservation.ts";
import { manualProgress, receiptWorkflowMode } from "../src/lib/receiptManualFlow.ts";
import {
  planMarketRows,
  serialCursor,
  stageBatch,
  confirmedReceiptRows,
  assertStageLinks,
} from "../src/lib/receiptSerialFlow.ts";

import { marketProductUrl, publicOfferObservation } from "../src/lib/receiptUniverseMarketOffer.ts";
import { storefrontWork, summarizeMarkets } from "../src/lib/receiptUniverseCoverage.ts";
test("November audit covers every linked market/account even with inaccessible, missing or partial market data", () => {
  const l=(id,mall,account,code)=>({id,key:"112838",mall,account,code});
  const tray=l("1","SMALL_00069","everysale999","44068148");
  const owned=l("2","SMALL_00014","andy801","42");
  const other=l("3","SMALL_00014","another","42");
  const lotte=l("4","SMALL_00130","andy801","LO2830875003");
  const more=l("5","SMALL_00130","another","LO123");
  const missing=l("6","SMALL_NEW","registered","111");
  const links=[tray,owned,other,lotte,more,missing];
  const data={ "@type":"Product",sku:"42",offers:{"@type":"Offer",price:260,priceCurrency:"KRW",availability:"https://schema.org/InStock"} };
  const markup=v=>'<script type="application/ld+json">'+JSON.stringify(v)+'</script>';
  const parse=(a,v)=>publicOfferObservation(a,markup(v),marketProductUrl(a),"2026-12-05T00:00:00Z");
  const observation=parse(owned,data);
  assert.equal(observation.state,"observed");
  assert.equal(observation.base,260);assert.equal(observation.onSale,true);assert.equal(observation.options,undefined);
  assert.match(matchStorefront(observation,{base:260,pack:1,multi:false,options:[]}),/미확인/);
  assert.equal(marketProductUrl(other),"");
  const marketData={...data,sku:lotte.code};
  assert.equal(parse(lotte,marketData).state,"unavailable");
  assert.equal(parse(lotte,{...marketData,offers:{...data.offers,seller:{identifier:lotte.account}}}).base,260);
  assert.equal(parse(lotte,{...marketData,offers:{...data.offers,url:"https://other.example/"+lotte.code,seller:{identifier:lotte.account}}}).state,"unavailable");
  assert.equal(parse(owned,{...data,offers:[data.offers,data.offers]}).state,"unavailable");
  assert.equal(parse(owned,{...data,sku:"999"}).state,"unavailable");
  const stored=new Map([[owned.id,observation],[lotte.id,{link:lotte,state:"unavailable",holdMarket:true,reason:"마켓 조회 응답 429"}]]);
  const work=storefrontWork(links,stored);
  assert.deepEqual(work.queues.map(q=>q.links),[[tray]]);
  assert.equal(work.done,5);
  assert.match(work.deferred(more),/429/);assert.match(work.deferred(missing),/판매자/);
  assert.throws(()=>storefrontWork([{...owned,account:"changed"}],stored),/달라/);
  assert.throws(()=>storefrontWork([tray,tray],stored),/중복/);
  const rows=links.map(link=>({...link,reason:work.deferred(link),...(stored.get(link.id)?.state==="observed"?{base:260,onSale:true}:{})}));
  const summary=summarizeMarkets(rows);
  assert.equal(summary.reduce((n,r)=>n+r.total,0),6);
  assert.equal(summary.reduce((n,r)=>n+r.unknown,0),5);
  assert.equal(summary.reduce((n,r)=>n+r.options,0),0);
  assert.equal(summary.length,6);
});

import { readMarketSlice } from "../src/lib/receiptUniverseMarketReads.ts";

const testLinks=(mall, size)=>Array.from({length:size},(_,i)=>({mall,id:mall+"-"+i,key:"112838",account:"a",code:String(i+1)}));
const observed=link=>({link,state:"observed",checkedAt:new Date().toISOString(),base:9500});
test("a slow storefront cannot block other sellers, while original results and same-market serialization survive resume",async()=>{
  const links=["A","B","C","D","E","F","G","H"].flatMap(m=>testLinks(m,4));
  const saved=new Map(), inflight=new Set(), seen=new Set();
  let release,advanced,maxInflight=0;
  const slow=new Promise(r=>release=r), fast=new Promise(r=>advanced=r);
  const queues=Array.from(new Set(links.map(l=>l.mall)),m=>({links:links.filter(l=>l.mall===m),lastReadAt:0}));
  let guard;
  const timer=new Promise((_,reject)=>guard=setTimeout(()=>reject(Error("fast market still waiting")),2000));
  const result=readMarketSlice(queues,async l=>{
    assert.ok(!inflight.has(l.mall));assert.ok(!seen.has(l.id));seen.add(l.id);
    inflight.add(l.mall);maxInflight=Math.max(maxInflight,inflight.size);
    if(l.id==="A-0")await slow;
    await new Promise(r=>setImmediate(r));inflight.delete(l.mall);
    return {...observed(l),...(l.mall==="C"?{state:"unavailable",holdMarket:true,reason:"마켓 조회 응답 429"}:{})};
  },async batch=>{
    for(const o of batch){assert.ok(!saved.has(o.link.id));saved.set(o.link.id,o)}
    if([...saved.values()].some(o=>o.link.mall==="B"&&o.link.id!=="B-0"))advanced();
  },{intervalMs:0});
  try{await Promise.race([fast,timer]);assert.ok(!saved.has("A-0"))}finally{clearTimeout(guard);release();await result}
  assert.equal(maxInflight,6);assert.equal(seen.size,29);assert.equal(saved.size,29);
  const resumed=storefrontWork(links,saved);
  assert.equal(resumed.done,links.length);assert.equal(resumed.queues.length,0);
});
test("a request cap preserves pending links; invalid identities or checkpoint failures cannot finalize the audit",async()=>{
  const links=testLinks("SMALL_00069",5), saved=new Map();
  const work=()=>storefrontWork(links,saved);
  const save=async records=>records.forEach(o=>saved.set(o.link.id,o));
  assert.equal(await readMarketSlice(work().queues,async l=>observed(l),save,{intervalMs:0,maxReads:2}),2);
  assert.deepEqual(work().queues[0].links,links.slice(2));assert.equal(work().done,2);
  await assert.rejects(()=>readMarketSlice(work().queues,async l=>observed({...l,account:"other"}),save,{intervalMs:0}),/다릅니다/);
  await assert.rejects(()=>readMarketSlice(work().queues,async l=>observed(l),async()=>{throw Error("checkpoint unavailable")},{intervalMs:0}),/checkpoint unavailable/);
  assert.equal(work().done,2);
  await readMarketSlice(work().queues,async l=>observed(l),save,{intervalMs:0});
  assert.equal(work().done,5);
});

const codes = ["BZZ1-1", "BZZ1-2"];
test("a new purchase cycle cannot choose the legacy sender while the live gate is closed", () => {
  assert.deepEqual(receiptWorkflowMode(false, false, false), { workflowVersion: 2, liveEnabled: false });
  assert.deepEqual(receiptWorkflowMode(false, false, true), { workflowVersion: 2, liveEnabled: true });
  assert.deepEqual(receiptWorkflowMode(false, true, false), { workflowVersion: 1, liveEnabled: true });
  assert.deepEqual(receiptWorkflowMode(true, true, false), { workflowVersion: 2, liveEnabled: false });
});
const fixture = codes.map((b, i) => ({
  goods_key: "801010",
  model_no: "MOCK104",
  optPtnOptCd: b,
  optId: String(410001 + i),
  optBarcode: "00000000085" + (9 + i),
  ptn_goods_cd: "BZZ1-1c",
  sale_status: "B",
  optStatus: "B",
}));
test("old listing 801010 is discovered from both physical locations when a price worksheet omits it", () => {
  const hits = receiptCatalogHits(codes, fixture);
  assert.deepEqual(
    reconcileReceiptUniverse(codes, hits, []).map((i) => [
      i.barcode,
      i.goodsKey,
      i.reason,
    ]),
    codes.map((b) => [b, "801010", "가격 후보에서 상품·옵션 누락"]),
  );
  const reasons = receiptAuditReasons({
    parentReceipt: "성공",
    optionReceipt: "성공",
    savedPrice: 7300,
    marketPrice: 9200,
    cost: 4900,
  });
  assert.ok(
    reasons.includes("가격 송신 증빙 없음") &&
      reasons.includes("개당 원가 2배 미달"),
  );
  assert.ok(!reasons.includes("판매중 송신 증빙 없음"));
  assert.deepEqual(reconcileReceiptUniverse(codes, hits, hits), []);
});
test("barcode or model hints cannot claim another option, and inactive or retirement candidates never become proof of a sale", () => {
  const data = [
    { ...fixture[0], optPtnOptCd: "", ptn_goods_cd: "", optBarcode: "BZZ1-2" },
    {
      ...fixture[1],
      goods_key: "100002",
      sale_status: "E",
      prod_group: "실재고 도매5번(도매꾹 땡처리)",
    },
  ];
  const hits = receiptCatalogHits(
    codes,
    data,
    new Map([["MOCK104", [codes[0]]]]),
  );
  assert.equal(hits[0].proof, "model");
  assert.equal(hits[0].barcode, codes[0]);
  assert.equal(hits[1].retirement, true);
  const reasons = reconcileReceiptUniverse(codes, hits, []).map(
    (i) => i.reason,
  );
  assert.deepEqual(reasons, [
    "입고 옵션 연결 확인",
    "입고 후 활성 연동 상품 미발견",
  ]);
  const changed = { ...fixture[0], optId: "other" };
  assert.equal(
    reconcileReceiptUniverse(
      [codes[0]],
      receiptCatalogHits([codes[0]], [changed]),
      [receiptCatalogHits(codes, fixture)[0]],
    ).length,
    2,
  );
});
test("same total cannot hide a changed market id; v2 only batches one product and 100 rows and reuses its original receipt", () => {
  const groups = [{ keys: ["801010", "801011"], malls: [] }];
  const rows = Array.from({ length: 240 }, (_, i) => ({
    id: String(300000 + i),
    key: i % 2 ? "801010" : "801011",
    mall: "M",
    label: "마켓",
    account: "seller",
    code: String(i + 1),
  }));
  const plan = planMarketRows("parent", "scope", groups, rows, 2);
  const events = [{ type: "serialPlan", plan }];
  const sizes = [];
  for (
    let cursor = serialCursor(plan, events);
    cursor.batch;
    cursor = serialCursor(plan, events)
  ) {
    const b = cursor.batch;
    sizes.push(b.rows.length);
    assert.equal(new Set(b.rows.map((r) => r.key)).size, 1);
    events.push({
      type: "serialResult",
      token: b.token,
      receipt: {
        token: b.token,
        popup: 5,
        frame: 0,
        rows: b.rows.map((r) => ({ id: r.id, outcome: "success" })),
      },
    });
  }
  assert.deepEqual(sizes, [100, 20, 100, 20]);
  assert.equal(confirmedReceiptRows(events).size, 240);
  const price = planMarketRows(
    "price",
    "price",
    groups,
    rows.map((r) => ({ ...r, expectedPrice: 10780 })),
    2,
  );
  assert.notEqual(stageBatch(price, 0).token, stageBatch(plan, 0).token);
  assert.doesNotThrow(() => assertStageLinks(price, plan, groups));
  assert.throws(() =>
    assertStageLinks(
      planMarketRows(
        "price",
        "price",
        groups,
        rows.map((r, i) => (i === 2 ? { ...r, id: "9999999" } : r)),
        2,
      ),
      plan,
      groups,
    ),
  );
});
test("v2 defers option transmission until prices have been read back, binds it to the price fingerprint and does it once", () => {
  const scope = "scope",
    keys = [codes[0]];
  const events = [
    { type: "serialStart", scope, version: 2 },
    {
      type: "indexed",
      scope,
      barcode: keys[0],
      products: [{ key: "801010", multi: true }],
    },
    { type: "saved", scope, barcode: keys[0], key: "801010" },
  ];
  const items = [
    {
      goods_key: "801010",
      state: "QUEUED",
      plan: { fingerprint: "v1", targets: [{ mallKey: "M" }] },
    },
  ];
  const view = () => manualProgress(scope, keys, events, items, true);
  const done = () =>
    events.push({
      type: view().next,
      scope,
      fingerprint: view().nextHash,
      occurredAt: "2026-12-05",
    });
  assert.equal(view().next, null);
  assert.equal(view().saleReady, false);
  assert.equal(view().priceStorageReady, true);
  items[0].state = "VERIFIED";
  assert.equal(view().next, "parent");
  done();
  assert.equal(view().next, "options");
  done();
  assert.equal(view().next, "price");
  done();
  assert.equal(view().next, "complete");
  items[0].plan.fingerprint = "v2";
  assert.equal(view().next, "options");
});
test("independent storefront verifies seller, selling unit, both purchasable options, and positive stock", () => {
  const link = {
    id: "100",
    key: "801010",
    mall: "SMALL_00069",
    account: "test-seller",
    code: "98000102",
  };
  const data = {
    basis: { no: link.code, status: "판매중" },
    seller: { id: link.account },
    price: { dome: 9200 },
    qty: { domeUnit: 1, inventory: 999 },
    channel: { dome: true },
    selectOpt: JSON.stringify({
      data: {
        x: { name: "화이트/40cm", dom: 1, hid: 0, qty: 999, domPrice: 0 },
        y: { name: "블랙/40cm", dom: 1, hid: 0, qty: 999, domPrice: 0 },
      },
    }),
  };
  const obs = domeObservation(link, { data }, "2026-12-05T03:00:00Z"),
    target = {
      base: 9200,
      pack: 1,
      multi: true,
      options: [
        { names: ["화이트40cm"], amount: 0 },
        { names: ["블랙40cm"], amount: 0 },
      ],
    };
  assert.equal(matchStorefront(obs, target), null);
  assert.match(matchStorefront(obs, { ...target, base: 10780 }), /기본가/);
  assert.match(matchStorefront(obs, { ...target, pack: 2 }), /단위/);
  assert.match(
    matchStorefront(obs, {
      ...target,
      options: [{ names: ["대형"], amount: 0 }],
    }),
    /식별/,
  );
  assert.equal(
    domeObservation({ ...link, account: "other" }, { data }, "now").state,
    "unavailable",
  );
  assert.ok(matchStorefront({ ...obs, onSale: false }, target));
});
