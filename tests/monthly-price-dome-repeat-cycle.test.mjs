import test from "node:test";
import assert from "node:assert/strict";
import * as repair from "../src/lib/receiptDomeRepair.ts";
import {
  correctionPolicyKey,
  finishLink,
  initialProgress,
} from "../src/lib/receiptCorrectionExecution.ts";
import { optionRangeHold } from "../src/lib/receiptSharedPolicy.ts";
import { manualHash } from "../src/lib/receiptManualFlow.ts";
import { loadModule } from "./monthly-price-module.mjs";

const origin = "121080",
  clone = "900001",
  oldCode = "BCE5-1f";
const cloneCode = oldCode + "_DOME_" + origin;
const sourceLink = {
  id: "3377209",
  key: origin,
  mall: "SMALL_00069",
  account: "andy8010",
  code: "64626599",
};
const peer = {
  ...sourceLink,
  id: "12345",
  mall: "SMALL_00001",
  account: "another",
  code: "999",
};
function cycle({ dedicated = true, history = true } = {}) {
  const link = { ...sourceLink, key: dedicated ? clone : origin };
  const details = [1720, 2150, 4230].map((offer, i) => ({
    barcode: "BCE5-" + (i + 1),
    optionId: String((dedicated ? 20 : 10) + i),
    name: i + 1 + "m",
    cost: offer / 2,
    units: 1,
    offer,
    targetSurcharge: offer - 1720,
  }));
  const row = {
    link,
    name: "붙이는 줄자",
    market: "도매꾹",
    group: "도매1",
    target: 1720,
    pack: 1,
    price: "일치",
    options: "수정 필요",
    details,
  };
  const parent = {
    input_snapshot: { rows: [row] },
    result_snapshot: finishLink(
      row,
      initialProgress(),
      "확인 필요",
      optionRangeHold,
    ),
  };
  const links = [link, peer];
  const products = details.map((d, i) => ({
    goods_key: origin,
    ptn_goods_cd: oldCode,
    optId: String(10 + i),
    optPtnOptCd: d.barcode,
    optBarcode: "0000" + i,
    optionName: d.name,
    model_no: "M1",
    prod_group: "도매1번",
    sale_price: 1720,
  }));
  if (dedicated)
    products.push(
      ...products.map((p, i) => ({
        ...p,
        goods_key: clone,
        ptn_goods_cd: cloneCode,
        optId: String(20 + i),
      })),
    );
  let saved,
    anchorWrites = 0;
  const db = {
    from() {
      let op, lookup;
      const q = {
        select() {
          return q;
        },
        eq(k, v) {
          if (k === "operation_type") op = v;
          return q;
        },
        contains(k, v) {
          assert.equal(k, "input_snapshot");
          lookup = v;
          return q;
        },
        async limit() {
          assert.deepEqual(JSON.parse(JSON.stringify(lookup)), {
            anchors: [
              {
                sourceCode: oldCode,
                cloneCode,
                row: { group: row.group, link: sourceLink },
              },
            ],
          });
          return { data: history ? [{ id: "from-earlier-cycle" }] : [] };
        },
        async maybeSingle() {
          return { data: op === "RECEIPT_POLICY_CORRECTION" ? parent : saved };
        },
        async upsert(v) {
          anchorWrites++;
          saved = structuredClone(v);
          return {};
        },
      };
      return q;
    },
  };
  const store = loadModule("../src/lib/receiptDomeSplitStore.ts", {
    "./monthlyPriceStore": { monthlyDb: async () => db },
    "./monthlyPriceCore": {
      purchaseRunDraftId: (x) => x,
      monthlyMonth: (x) => x,
    },
    "./receiptCorrectionPreviewStore": {
      correctionBasis: async () => ({ eligible: [row] }),
    },
    "./receiptCorrectionExecution": { correctionPolicyKey },
    "./receiptUniverseMarkets": {
      readReceiptMarkets: async (_, keys) =>
        links.filter((l) => keys.includes(l.key)),
    },
    "./shopling/shoplingReadClient": {
      shoplingReadConfigFromEnv: () => ({}),
      ShoplingReadClient: class {
        async readProductsByIds(keys) {
          return products.filter((p) => keys.includes(p.goods_key));
        }
        async readProductsByPartnerCodes(keys) {
          return products.filter((p) => keys.includes(p.ptn_goods_cd));
        }
      },
    },
    "./receiptManualFlow": { manualHash },
    "./receiptDomeRepair": repair,
  });
  return { store, products, links, writes: () => anchorWrites };
}

test("new-cycle preflight option hold reuses an existing dedicated listing once at current policy offers", async () => {
  const h = cycle(),
    load = () => h.store.prepareDomeSplits("next-draft", "2027-01", true);
  const [a] = await load();
  await load();
  assert.equal(h.writes(), 1);
  const r = await h.store.inspectDomeSplit(a);
  assert.equal(r.state, "ready");
  assert.equal(r.clone, clone);
  assert.equal(r.peerCount, 1);
  assert.equal(r.row.link.code, sourceLink.code);
  assert.equal(r.row.target, 2150);
  assert.deepEqual(
    Array.from(r.row.details, (d) => d.optionId),
    ["20", "21", "22"],
  );
  assert.deepEqual(
    Array.from(r.row.details, (d) => r.row.target + d.targetSurcharge),
    [1720, 2150, 4230],
  );
  h.links.push({ ...peer, key: clone, id: "other" });
  await assert.rejects(() => h.store.inspectDomeSplit(a), /다른 마켓/);
  h.links.pop();
  h.products[0].sale_price++;
  await assert.rejects(() => h.store.inspectDomeSplit(a), /원본/);
});
test("new shared item can open the copy workflow; unproven prior mapping or duplicate never opens another copy", async () => {
  const h = cycle({ dedicated: false });
  const [a] = await h.store.prepareDomeSplits("new-draft", "2027-01", true);
  const r = await h.store.inspectDomeSplit(a);
  assert.equal(r.state, "copy");
  assert.equal(r.cloneCode, cloneCode);
  const missing = cycle({ history: false });
  await assert.rejects(
    () => missing.store.prepareDomeSplits("new", "2027-01", true),
    /분리 이력/,
  );
  assert.equal(missing.writes(), 0);
  const collision = cycle();
  collision.products.push({
    ...collision.products.at(-1),
    goods_key: "900009",
  });
  await assert.rejects(
    () => collision.store.prepareDomeSplits("new", "2027-01", true),
    /중복/,
  );
  assert.equal(collision.writes(), 0);
  assert.throws(
    () => repair.dedicatedSourceKey(cloneCode + "_DOME_" + clone),
    /식별/,
  );
});
