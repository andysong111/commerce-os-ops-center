import test from "node:test";
import assert from "node:assert/strict";
import {
  correctionRow,
  correctionMatches,
} from "../src/lib/receiptUniverseCorrections.ts";
const link = {
  key: "112838",
  id: "3251440",
  mall: "SMALL_00069",
  account: "everysale999",
  code: "44068148",
};
const ids = ["22988193", "22988190"],
  codes = ["BDE1-1", "BDE1-2"],
  names = ["블랙40cm", "화이트 40cm"];
const hits = codes.map((barcode, i) => ({
  barcode,
  goodsKey: link.key,
  optionId: ids[i],
  proof: "option",
  group: "도매3번",
  parent: "B",
  option: "B",
}));
const skus = new Map(
  codes.map((code, i) => [
    code,
    { cost: 5057, name: "멀티탭 트레이", optionName: names[i] },
  ]),
);
const observed = {
  link,
  state: "observed",
  base: 9500,
  pack: 1,
  onSale: true,
  checkedAt: "2026-12-04T22:18:49Z",
  options: [
    { name: "화이트/40cm", available: true, surcharge: 0 },
    { name: "블랙/40cm", available: true, surcharge: 0 },
    { name: "블랙/55cm", available: false, surcharge: 0 },
  ],
};
const input = {
  link,
  hits,
  multi: true,
  inconsistent: false,
  observed,
  skus,
  fixed: new Set(),
  deferred: "",
};
test("November tray 112838: both bought options below wholesale 3 policy even though original price worksheet omitted this code", () => {
  const r = correctionRow(input);
  assert.equal(r.price, "인상 필요");
  assert.equal(r.parent, "일치");
  assert.equal(r.target, null);
  assert.deepEqual(
    r.details.map((d) => [d.current, d.unitPrice, d.available]),
    [
      [9500, 11130, true],
      [9500, 11130, true],
    ],
  );
  assert.equal(r.options, "확인 필요");
  assert.ok(correctionMatches(r, "가격 인상"));
  assert.ok(correctionMatches(r, "확인 필요"));
});
test("receipt-only, missing ownership, fixed price, retired listings and ambiguous options do not create spurious price corrections", () => {
  for (const alter of [
    { observed: undefined },
    { observed: { ...observed, link: { ...link, account: "other" } } },
    { hits: hits.map((h) => ({ ...h, proof: "model" })) },
    { inconsistent: true },
    { link: { ...link, account: "other" } },
    {
      observed: {
        ...observed,
        options: [...observed.options, ...observed.options],
      },
    },
  ])
    assert.equal(correctionRow({ ...input, ...alter }).price, "확인 필요");
  assert.equal(
    correctionRow({ ...input, fixed: new Set([codes[0]]) }).price,
    "현재가 유지",
  );
  assert.equal(
    correctionRow({
      ...input,
      hits: hits.map((h) => ({ ...h, retirement: true })),
    }).price,
    "제외",
  );
  assert.equal(
    correctionRow({
      ...input,
      observed: undefined,
      hits: hits.map((h) => ({ ...h, parent: "C", option: "C" })),
    }).options,
    "수정 필요",
  );
});
const candidate = {
  goodsKey: link.key,
  productGroup: "도매3",
  pricingBasis: "RECEIVED_COST",
  reason: null,
  options: codes.map((barcode, i) => ({
    barcode,
    optionId: ids[i],
    unitsPerOrder: 1,
  })),
};
const plan = {
  goodsKey: link.key,
  productGroup: "도매3",
  pricingBasis: "RECEIVED_COST",
  groupResolution: "EXACT",
  targets: [
    {
      kind: "BASE_PRICE",
      options: codes.map((barcode, i) => ({
        barcode,
        optionId: ids[i],
        optionValue: names[i],
        targetAmount: 0,
      })),
    },
    { kind: "MALL_PRICE", mallKey: link.mall, target: { sellPrice: 11130 } },
  ],
};
test("exact unchanged plan distinguishes increases, decreases, match, option-only and blocked pack", () => {
  for (const [before, expect] of [
    [9500, "인상 필요"],
    [15000, "인하 필요"],
    [11130, "일치"],
  ])
    assert.equal(
      correctionRow({
        ...input,
        candidate,
        plan,
        observed: { ...observed, base: before },
      }).price,
      expect,
    );
  const option = correctionRow({
    ...input,
    candidate,
    plan,
    observed: {
      ...observed,
      base: 11130,
      options: observed.options.map((o) => ({ ...o, surcharge: 70 })),
    },
  });
  assert.equal(option.options, "수정 필요");
  assert.equal(option.price, "일치");
  assert.equal(
    correctionRow({
      ...input,
      candidate,
      plan,
      observed: { ...observed, pack: 5 },
    }).price,
    "확인 필요",
  );
  assert.equal(
    correctionRow({
      ...input,
      observed: {
        ...observed,
        options: observed.options.map((o, i) => ({
          ...o,
          surcharge: i === 0 ? 4000 : 0,
        })),
      },
    }).price,
    "인상 필요",
  );
});

test("a newly identified multi-option base requires full option coverage and exact verified units", () => {
  const complete = { ...observed, options: observed.options.slice(0, 2) };
  const r = correctionRow({ ...input, candidate, observed: complete });
  assert.equal(r.target, 11130);
  assert.equal(r.price, "인상 필요");
  assert.equal(r.options, "일치");
  assert.equal(correctionRow({ ...input, candidate }).target, null);
  assert.equal(correctionRow({ ...input, candidate: { ...candidate, productGroup: "도매1" }, observed: complete }).target, null);
});
