import test from "node:test";
import assert from "node:assert/strict";
import {
  supplierChange,
  retainedProductCode,
  checkSupplierOwners,
  exactDomeRow,
  rejectionKind,
  splitOptionPrices,
  negativeOptionRefusal,
  floorTapeOptions,
  sameListing,
} from "../src/lib/receiptDomeRepair.ts";

const link = {
  key: "117412",
  id: "3359348",
  account: "andy8010",
  mall: "SMALL_00069",
  code: "50839080",
};
const row = { link, market: "도매꾹", group: "도매1" };
const failure = {
  id: link.id,
  outcome: "failure",
  reason: "상품 수정 실패(1) : 공급사상품코드 값이 잘못되었습니다",
};
const original = {
  id: link.id,
  key: link.key,
  account: link.account,
  market: "도매꾹",
  result: "마켓 거절",
  stages: ["price"],
  receipts: [{ rows: [failure] }],
};
test("only exact final account refusal enters the repair lane", () => {
  assert.equal(rejectionKind(original), "supplier");
  assert.ok(exactDomeRow(row, original));
  assert.equal(exactDomeRow({ ...row, group: "도매3" }, original), false);
  for (const r of [
    { ...original, account: "sns@276588" },
    { ...original, result: "반영 확인" },
    { ...original, receipts: [{ rows: [{ ...failure, id: "7" }] }] },
    {
      ...original,
      receipts: [
        { rows: [failure] },
        { rows: [{ ...failure, outcome: "success" }] },
      ],
    },
  ])
    assert.equal(rejectionKind(r), undefined);
});
test("thirteen historical suffixes keep the original family and unique suffix", () => {
  const cases = {
    "BAB5-1": [36, 35, 29],
    "BAC4-1": [22, 19, 17, 13],
    "BBA7-1": [11, 10, 8, 5, 4, 2],
  };
  const repaired = new Set();
  for (const [base, ns] of Object.entries(cases))
    for (const n of ns) {
      const change = supplierChange(base + "(" + n + ")", [
        base === "BAC4-1" ? "BAC4-2" : base,
      ]);
      assert.equal(change.after, base + "_" + n);
      repaired.add(change.after);
      checkSupplierOwners(link.key, change, change.before, []);
      checkSupplierOwners(link.key, change, change.after, [
        { goods_key: link.key, ptn_goods_cd: change.after },
      ]);
      assert.throws(() =>
        checkSupplierOwners(link.key, change, change.after, []),
      );
      assert.throws(() =>
        checkSupplierOwners(link.key, change, change.before, [
          { goods_key: "999999", ptn_goods_cd: change.after },
        ]),
      );
    }
  assert.equal(repaired.size, 13);
  assert.throws(() => supplierChange("BAC4-1(17)", ["BCA4-1"]));
  assert.throws(() => retainedProductCode([], link.key));
});
test("all four tape group offers stay within the Domeggook option range at unchanged purchase price", () => {
  for (const offers of [
    [1720, 2150, 4230],
    [1980, 2470, 4860],
    [1890, 2360, 4650],
    [2240, 2790, 5500],
  ]) {
    const repeated = offers.flatMap((x) => [x, x]);
    const { base, amounts } = splitOptionPrices(repeated);
    assert.equal(base, offers[1]);
    assert.deepEqual(
      amounts.map((n) => base + n),
      repeated,
    );
    assert.ok(amounts.every((n) => n > -base && n <= base));
  }
});
test("mapping must preserve account and listing exactly", () => {
  assert.ok(sameListing(link, { ...link, key: "123456" }));
  for (const other of [
    { ...link, account: "andy8010 " },
    { ...link, id: "9" },
    { ...link, code: "0" + link.code },
  ])
    assert.equal(sameListing(link, other), false);
});

test("the authorized fallback changes only the negative one-metre choices after a matching original rejection", () => {
  const o = {
    ...original,
    receipts: [
      {
        rows: [
          { ...failure, reason: "주문옵션의 추가금액이 허용구간을 넘습니다" },
        ],
      },
    ],
  };
  assert.equal(negativeOptionRefusal(o), true);
  assert.equal(
    negativeOptionRefusal({
      ...o,
      receipts: [{ rows: [{ ...failure, reason: "일시적 오류" }] }],
    }),
    false,
  );
  const before = {
    name: "붙이는 줄자",
    target: 2150,
    details: [
      { name: "1미터 정방향", offer: 1720, targetSurcharge: -430 },
      { name: "5미터 역방향", offer: 4230, targetSurcharge: 2080 },
    ],
  };
  assert.deepEqual(
    floorTapeOptions(before).details.map((d) => d.offer),
    [2150, 4230],
  );
  assert.equal(before.details[0].offer, 1720);
  assert.throws(() => floorTapeOptions({...before, name:"다른 상품"}));
  assert.throws(() =>
    floorTapeOptions({
      ...before,
      details: [{ ...before.details[0], name: "2미터" }],
    }),
  );
});
