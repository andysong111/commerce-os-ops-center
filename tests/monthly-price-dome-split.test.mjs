import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./monthly-price-module.mjs";
import * as dome from "../src/lib/receiptDomeRepair.ts";
import * as model from "../src/lib/receiptCorrectionExecution.ts";
import { manualHash } from "../src/lib/receiptManualFlow.ts";

test("A4 copy, A25 remap, interrupted restart, and peer protection on the four tape policies", async () => {
  for (const [i, offers] of [
    [1720, 2150, 4230],
    [1980, 2470, 4860],
    [1890, 2360, 4650],
    [2240, 2790, 5500],
  ].entries()) {
    const key = String(121080 + i),
      account = ["andy8010", "buzz1237", "everysale999", "andy80101"][i];
    const link = {
      key,
      mall: "SMALL_00069",
      account,
      id: String(3370000 + i),
      code: String(64000000 + i),
    };
    const source = offers.flatMap((offer, j) =>
      ["정", "역"].map((dir, k) => ({
        goods_key: key,
        prod_group: "도매" + (i + 1) + "번",
        model_no: "aaa415",
        ptn_goods_cd: "BCE5-1f",
        optId: String(51 + 2 * j + k),
        optPtnOptCd: "BCE" + (5 + k) + "-" + (j + 1),
        optionName: "길이: " + dir + j,
        optBarcode: "BCE" + (5 + k) + "-" + (j + 1),
        sale_status: "B",
        optStatus: "B",
        optAmt: "0",
        offer,
      })),
    );
    const row = {
      link,
      group: "도매" + (i + 1),
      market: "도매꾹",
      pack: 1,
      target: offers[0],
      options: "일치",
      price: "인하 필요",
      codes: source.map((p) => p.optPtnOptCd),
      details: source.map((p) => ({
        cost: 100,
        units: 1,
        offer: p.offer,
        name: p.optionName,
        optionId: p.optId,
        barcode: p.optPtnOptCd,
        targetSurcharge: p.offer - offers[0],
      })),
    };
    const progress = model.finishLink(
      row,
      {
        ...model.initialProgress(),
        stages: ["options"],
        receipts: [
          {
            rows: [
              {
                id: link.id,
                outcome: "failure",
                reason: "주문옵션의 추가금액이 허용구간을 넘습니다",
              },
            ],
          },
        ],
      },
      "마켓 거절",
      "거절",
    );
    const original = {
      input_snapshot: { rows: [row] },
      result_snapshot: progress,
    };
    let saved = null,
      links = [
        link,
        {
          ...link,
          mall: "SMALL_00014",
          id: "99",
          code: "080",
          account: "Unrelated",
        },
      ],
      copy = [];
    const db = {
      from() {
        let op;
        const q = {
          select() {
            return q;
          },
          eq(k, v) {
            if (k === "operation_type") op = v;
            return q;
          },
          async maybeSingle() {
            return { data: op === "RECEIPT_DOME_SPLIT" ? saved : original };
          },
          async upsert(record) {
            if (!saved) saved = structuredClone(record);
            return {};
          },
        };
        return q;
      },
    };
    const api = loadModule("../src/lib/receiptDomeSplitStore.ts", {
      "./monthlyPriceStore": { monthlyDb: async () => db },
      "./monthlyPriceCore": {
        monthlyMonth: (x) => x,
        purchaseRunDraftId: (x) => x,
      },
      "./receiptCorrectionPreviewStore": {
        correctionBasis: async () => ({ revision: "r", eligible: [row] }),
      },
      "./receiptCorrectionExecution": model,
      "./receiptUniverseMarkets": { readReceiptMarkets: async () => links },
      "./receiptManualFlow": { manualHash },
      "./receiptDomeRepair": dome,
      "./shopling/shoplingReadClient": {
        shoplingReadConfigFromEnv: () => ({}),
        ShoplingReadClient: class {
          async readProductsByIds() {
            return [...source, ...copy];
          }
          async readProductsByPartnerCodes() {
            return copy;
          }
        },
      },
    });
    const [a] = await api.prepareDomeSplits("draft", "2026-11", true);
    assert.equal((await api.inspectDomeSplit(a)).state, "copy");
    copy = source.map((p) => ({
      ...p,
      goods_key: "900001",
      ptn_goods_cd: a.cloneCode,
      optId: String(1000 + Number(p.optId)),
    }));
    assert.equal((await api.inspectDomeSplit(a)).state, "map");
    links[0] = { ...link, key: "900001" };
    const ready = await api.inspectDomeSplit(a);
    assert.equal(ready.state, "ready");
    assert.equal(ready.row.target, offers[1]);
    for (const d of ready.row.details) {
      assert.equal(d.offer, d.targetSurcharge + ready.row.target);
      assert.ok(Number(d.optionId) > 1000);
    }
    assert.equal(
      (await api.prepareDomeSplits("draft", "2026-11", true))[0].cloneCode,
      a.cloneCode,
    );
    links[1].account = "unrelated";
    await assert.rejects(() => api.inspectDomeSplit(a), /다른 마켓/);
    links[1].account = "Unrelated";
    copy[0].optBarcode = "different";
    await assert.rejects(() => api.inspectDomeSplit(a), /바코드/);
    copy[0].optBarcode = source[0].optBarcode;
    source[1].optAmt = "110";
    await assert.rejects(() => api.inspectDomeSplit(a), /원본 가격/);
  }
});
