import test from "node:test";
import assert from "node:assert/strict";
import {
  compareSavedPrices,
  inspectStoredProduct,
  previewTargets,
} from "../src/lib/receiptCorrectionPreview.ts";

const link = {
  key: "112838",
  id: "3251440",
  mall: "SMALL_00069",
  account: "everysale999",
  code: "44068148",
};
const correction = {
  link,
  group: "도매3",
  options: "수정 필요",
  details: [
    { optionId: "100", barcode: "BDE1-1", targetSurcharge: 0 },
    { optionId: "101", barcode: "BDE1-2", targetSurcharge: 500 },
  ],
};
const goods = correction.details.map((d) => ({
  goods_key: link.key,
  prod_group: "도매3번",
  sale_status: "B",
  optId: d.optionId,
  optPtnOptCd: d.barcode,
  optStatus: "B",
  optAmt: d.targetSurcharge,
}));
const item = {
  link,
  target: 11130,
  base: 9500,
  stored: inspectStoredProduct(correction, goods, [link]),
};
const now = Date.now();
const row = {
  mallKey: link.mall,
  source: "header",
  sellPrice: 7900,
  purchasePrice: 3950,
  consumerPrice: 11850,
};
const observation = {
  goodsKey: link.key,
  observedAt: now,
  pageUrl:
    "https://kt.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id=112838",
  rows: [row, { ...row, mallKey: "SMALL_00001", sellPrice: 8400 }],
};

test("November tray with unconfirmed base is held; fixed/unchanged rows excluded and policy decreases included", () => {
  const rows = [
    ["인상 필요", null],
    ["인상 필요", 11130],
    ["인하 필요", 2000],
    ["현재가 유지", 400],
    ["일치", 500],
    ["확인 필요", 600],
    ["인상 필요", 100000000],
  ].map(([price, target]) => ({ link, price, target }));
  assert.deepEqual(previewTargets(rows), {
    eligible: [rows[1], rows[2]],
    pending: 2,
  });
});
test("compares exact stored mall and consumer price independently of actual market and other malls", () => {
  assert.equal(item.stored.reason, "");
  const r = compareSavedPrices(item, observation, "", now);
  assert.equal(r.saved, 7900);
  assert.equal(r.base, 9500);
  assert.deepEqual(r.changes, ["쇼핑몰별 판매가", "소비자가"]);
  const same = { ...row, sellPrice: 11130, consumerPrice: 22260 };
  assert.equal(
    compareSavedPrices(item, { ...observation, rows: [same] }, "", now).result,
    "원장 일치",
  );
  assert.deepEqual(
    compareSavedPrices(
      item,
      { ...observation, rows: [{ ...same, consumerPrice: 16000 }] },
      "",
      now,
    ).changes,
    ["소비자가"],
  );
});

test("a policy-matched price still previews confirmed parent and option changes on future receipts", () => {
  const normal = {link, price:"일치", target:11130, parent:"일치", options:"일치"};
  const parent = {...normal, parent:"전환 필요"}, option = {...normal,options:"수정 필요"};
  const both = {...parent, options:"수정 필요"};
  assert.deepEqual(previewTargets([normal,parent,option,both,{...option,price:"현재가 유지"},
    {...parent,price:"제외"},{...normal,options:"확인 필요"}]).eligible,[parent,option,both]);
});
test("account, product group and exact option membership must still agree with the saved audit", () => {
  for (const [variants, links] of [
    [goods, [{ ...link, account: "other" }]],
    [goods, [link, link]],
    [[{ ...goods[0], prod_group: "도매5" }, goods[1]], [link]],
    [[goods[0]], [link]],
    [[goods[0], goods[0]], [link]],
    [[goods[0], { ...goods[1], optPtnOptCd: "BDE3-1" }], [link]],
  ]) {
    assert.ok(inspectStoredProduct(correction, variants, links).reason);
  }
});
test("missing popup, wrong product, stale observation and conflicting same-mall rows remain unresolved", () => {
  for (const obs of [
    undefined,
    { ...observation, goodsKey: "1111" },
    { ...observation, observedAt: now - 31000 },
    { ...observation, rows: [{ ...row, mallKey: "SMALL_00001" }] },
    { ...observation, rows: [row, { ...row, sellPrice: 9000 }] },
  ]) {
    const r = compareSavedPrices(item, obs, "", now);
    assert.equal(r.result, "확인 필요");
    assert.equal(r.saved, null);
  }
});
test("keeps product sale state, option state and option surcharge differences when the price popup is unavailable", () => {
  const variants = goods.map((p, i) => ({
    ...p,
    sale_status: "C",
    optStatus: i ? "B" : "C",
    optAmt: 0,
  }));
  const stored = inspectStoredProduct(correction, variants, [link]);
  const r = compareSavedPrices(
    { ...item, stored },
    null,
    "가격 조회 실패",
    now,
  );
  assert.deepEqual(r.changes, [
    "상품 판매중",
    "입고 옵션 판매중",
    "옵션 추가금",
  ]);
  assert.equal(r.result, "확인 필요");
});
