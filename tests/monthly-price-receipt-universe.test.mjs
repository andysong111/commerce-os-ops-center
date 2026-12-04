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
