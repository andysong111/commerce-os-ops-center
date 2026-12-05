import test from "node:test";
import assert from "node:assert/strict";
import * as model from "../src/lib/receiptCorrectionExecution.ts";
import { validateBatchReceipt } from "../src/lib/receiptSerialFlow.ts";
import { inspectStoredProduct } from "../src/lib/receiptCorrectionPreview.ts";
import { loadModule } from "./monthly-price-module.mjs";

const link = {
  id: "3251440",
  key: "112838",
  mall: "SMALL_00069",
  account: "everysale999",
  code: "44068148",
};
const target = 11130;
const row = {
  link,
  market: "도매꾹",
  pack: 1,
  target,
  group: "도매3",
  price: "인상 필요",
  options: "해당 없음",
  details: [
    {
      barcode: "BDE1-1",
      optionId: "11",
      name: "블랙",
      offer: target,
      units: 1,
      cost: 5057,
      targetSurcharge: null,
    },
  ],
};
const quote = (base = 9500) => ({
  link,
  state: "observed",
  onSale: true,
  base,
  pack: 1,
  options: [],
});
const source = (sellPrice = 7900, consumerPrice = 11850) => ({
  goodsKey: link.key,
  pageUrl:
    "https://kt.shopling.co.kr/prod/prodShopInfo.phtml?mode=price_chg&prod_id=" +
    link.key,
  observedAt: Date.now(),
  rows: [
    {
      source: "header",
      mallKey: link.mall,
      sellPrice,
      consumerPrice,
      purchasePrice: 3950,
    },
  ],
});
const stored = { parent: "판매중", reason: "", options: [] };
test("November BAB5-1 covers cannot reactivate four other designs sharing the leaf barcode", () => {
  const duplicate = [
    "27080549",
    "27080550",
    "27080551",
    "27080552",
    "27080553",
  ].map((optionId) => ({ optionId, barcode: "BAB5-1", name: "나뭇잎" }));
  assert.match(
    inspectStoredProduct({ ...row, details: duplicate }, [], []).reason,
    /같은 입고 B코드/,
  );
});
test("single Shopling item with one zero-surcharge marketplace choice can correct its base price", () => {
  const offer = {
    ...quote(),
    options: [{ name: "블랙", available: true, surcharge: 0 }],
  };
  assert.deepEqual(
    model.correctionDecision(row, stored, source(), offer).stages,
    ["price"],
  );
  for (const change of [
    { name: "다른 옵션" },
    { surcharge: 500 },
    { available: false },
  ])
    assert.throws(() =>
      model.correctionDecision(row, stored, source(), {
        ...offer,
        options: [{ ...offer.options[0], ...change }],
      }),
    );
});
test("option change addresses the exact selection; omits warehouse, numeric barcode, stock and parent price", () => {
  const option = loadModule("../src/lib/shopling/shoplingOptionStatus.ts", {
    "@/lib/shopling/simpleXml": {},
    "@/lib/shopling/shoplingReadClient": {},
    "@/lib/shopling/shoplingTlsTransport": {},
  });
  const xml = option.buildExactOptionFieldsXml(
    { loginId: "test", companyId: "test", authKey: "test" },
    { goodsKey: link.key, selection: [{ title: "색상", value: "블랙" }] },
    { amount: 0, status: "B" },
  );
  assert.match(xml, /<optStatus>B<\/optStatus>/);
  assert.match(xml, /<optAmt>0<\/optAmt>/);
  assert.match(xml, /블랙/);
  assert.doesNotMatch(xml, /optBarcode|optPtnOptCd|optQty|sale_price/);
});
test("a persisted policy key survives jsonb field reordering and changes with received cost, pack or target", () => {
  const persisted = JSON.parse(JSON.stringify(row));
  persisted.link = Object.fromEntries(Object.entries(persisted.link).reverse());
  assert.equal(
    model.correctionPolicyKey(persisted),
    model.correctionPolicyKey(row),
  );
  for (const r of [
    { ...row, pack: 10 },
    { ...row, target: 9000 },
    { ...row, details: [{ ...row.details[0], cost: 4880 }] },
  ])
    assert.notEqual(
      model.correctionPolicyKey(r),
      model.correctionPolicyKey(row),
    );
});
test("November tray with an unresolved base is held, including when a previous price receipt exists", () => {
  for (const r of [
    { ...row, target: null },
    { ...row, target: 9500 },
    { ...row, details: [{ ...row.details[0], units: 2 }] },
  ])
    assert.throws(() => model.correctionDecision(r, stored, source(), quote()));
  assert.throws(() =>
    model.correctionDecision(row, stored, source(), {
      ...quote(),
      link: { ...link, account: "other" },
    }),
  );
});
test("matched ledger still sends differing market price, skips matches and supports decreases", () => {
  assert.deepEqual(
    model.correctionDecision(row, stored, source(target, target * 2), quote()),
    { edits: [], stages: ["price"] },
  );
  assert.deepEqual(
    model.correctionDecision(
      row,
      stored,
      source(target, target * 2),
      quote(target),
    ),
    { edits: [], stages: [] },
  );
  assert.equal(
    model.correctionDecision(row, stored, source(14000, 28000), quote(14000))
      .edits[0].target,
    target,
  );
});
test("parent first, one option send for amount and availability together; unsupported option identity is held", () => {
  const r = {
    ...row,
    options: "수정 필요",
    details: [{ ...row.details[0], targetSurcharge: 0 }],
  };
  const s = {
    ...stored,
    parent: "품절",
    options: [
      { code: "BDE1-1", id: "11", state: "품절", saved: 500, target: 0 },
    ],
  };
  const actual = {
    ...quote(),
    options: [{ name: "블랙", available: false, surcharge: 500 }],
  };
  const d = model.correctionDecision(r, s, source(), actual);
  assert.deepEqual(d.stages, ["parent", "options", "price"]);
  assert.deepEqual(
    d.edits.map((e) => e.kind),
    ["parent", "option", "price"],
  );
  assert.deepEqual([d.edits[1].amount, d.edits[1].status], [0, "B"]);
  assert.throws(() =>
    model.correctionDecision(r, s, source(), { ...actual, options: [] }),
  );
  assert.ok(model.policyMarketResult(r, actual));
});

function harness({ initiallyCorrect = false, ambiguous = false } = {}) {
  let j = null,
    writeCalls = 0,
    verifiedPrice = 9500,
    storedPrice = initiallyCorrect ? target : 7900;
  const db = {
    from() {
      let update = null,
        version;
      const q = {
        select() {
          return q;
        },
        eq(k, v) {
          if (k === "result_snapshot->>version") version = Number(v);
          return q;
        },
        async maybeSingle() {
          return { data: structuredClone(j) };
        },
        async upsert(x) {
          if (!j)
            j = {
              ...structuredClone(x),
              id: "11111111-1111-4111-8111-111111111111",
            };
          return {};
        },
        update(u) {
          update = u;
          return q;
        },
        then(resolve) {
          if (!update || j.result_snapshot.version !== version)
            return resolve({ data: [] });
          j = { ...j, ...structuredClone(update) };
          return resolve({ data: [structuredClone(j)] });
        },
      };
      return q;
    },
  };
  const modules = {
    "./monthlyPriceStore": { monthlyDb: async () => db },
    "./monthlyPriceCore": {
      monthlyMonth: (x) => x,
      purchaseRunDraftId: (x) => x,
    },
    "./receiptCorrectionPreviewStore": {
      correctionBasis: async () => ({ revision: "r", eligible: [row] }),
    },
    "./receiptCorrectionPreview": { inspectStoredProduct: () => stored },
    "./receiptUniverseMarkets": { readReceiptMarkets: async () => [link] },
    "./receiptMarketObservation": {
      readReceiptStorefront: async () => quote(verifiedPrice),
    },
    "./shopling/shoplingReadClient": {
      shoplingReadConfigFromEnv: () => ({}),
      ShoplingReadClient: class {
        async readProductsByIds() {
          return [];
        }
      },
    },
    "./monthlyPriceShopling": {
      writeMonthlyShoplingPrice: async (key, w) => {
        assert.equal(w.target.sellPrice, target);
        assert.equal(w.target.consumerPrice, target * 2);
        writeCalls++;
        if (ambiguous) throw Error("lost acknowledgement");
        storedPrice = target;
      },
    },
    "./shopling/shoplingOptionStatus": {},
    "./shoplingCardQueueStore": { requireCorrectionTurn: async () => {} },
    "./receiptSerialFlow": { validateBatchReceipt },
    "./receiptCorrectionExecution": model,
  };
  const api = loadModule(
    "../src/lib/receiptCorrectionExecutionStore.ts",
    modules,
  );
  const call = (action, more = {}) =>
    api.correctionAction({
      draftId: "draft",
      month: "2026-11",
      action,
      version: j?.result_snapshot.version,
      revision: "r",
      ids: [link.id],
      observation: source(
        storedPrice,
        storedPrice === target ? 2 * target : 11850,
      ),
      ...more,
    });
  return {
    call,
    api,
    count: () => writeCalls,
    dbJob: () => j,
    reflect: () => {
      verifiedPrice = target;
    },
  };
}
test("restart after a lost write acknowledgement may only inspect; original popup and independent market read gate completion", async () => {
  const h = harness({ ambiguous: true });
  await h.call("start");
  assert.equal((await h.call("inspect")).phase, "writing");
  assert.equal(h.count(), 1);
  await h.call("inspect");
  await h.call("start");
  assert.equal(h.count(), 1);
  h.dbJob().result_snapshot.until = 0;
  assert.equal((await h.call("inspect")).outcomes[0].result, "확인 필요");
  assert.equal(h.count(), 1);
  assert.equal(h.dbJob().status, "AWAITING_APPROVAL");
});
test("one accepted correction, duplicate start and receipt cannot resubmit; late market reflection verified read-only", async () => {
  const h = harness();
  await h.call("start");
  await h.call("inspect");
  const a = await h.call("inspect");
  assert.equal(a.phase, "send");
  assert.equal(h.count(), 1);
  const owner = "11111111-1111-4111-8111-111111111112",
    token = a.batch.token;
  const p = await h.call("permit", { owner, token });
  assert.equal(p.owner, owner);
  assert.equal((await h.call("start")).batch.token, token);
  assert.equal(
    (await h.api.correctionCanonical("receipt-correction:" + a.id, "2026-11"))
      .serial.owner,
    owner,
  );
  const receipt = {
    token,
    popup: 12,
    frame: 0,
    rows: [{ id: link.id, outcome: "success" }],
  };
  await assert.rejects(() =>
    h.call("receipt", { owner, token, receipt: { ...receipt, popup: 0 } }),
  );
  const recorded = t => h.api.hasCorrectionReceipt("draft", "2026-11", t);
  assert.equal(await recorded(token), false);
  const b = await h.call("receipt", { owner, token, receipt });
  assert.equal(await recorded(token), true);
  assert.equal(await recorded("0".repeat(64)), false);
  assert.equal(b.phase, "market");
  assert.equal(
    (await h.call("receipt", { owner, token, receipt, version: p.version }))
      .version,
    b.version,
  );
  const end = await h.call("market");
  assert.equal(end.done, true);
  assert.equal(await recorded(token), true);
  assert.equal(end.outcomes[0].result, "확인 필요");
  h.reflect();
  const recheck = await h.call("recheck", { linkId: link.id });
  assert.equal(recheck.outcomes[0].result, "반영 확인");
  assert.equal(recheck.outcomes[0].receipts.length, 1);
  assert.equal(h.count(), 1);
});


test("expired login recovery only checks the dedicated login window before resuming", async () => {
  const commands=[];
  let state="READY";
  const runner=loadModule("../src/lib/receiptCorrectionRunner.ts",{
    "./shoplingCardTurn":{}, "./monthlyPriceContract":{},
    "./monthlyPriceBridge":{monthlyPriceBridge:async command=>{
      commands.push(command);return {loginState:state};
    }},
  });
  assert.equal(await runner.waitForCorrectionLogin(()=>true),true);
  assert.deepEqual(commands,["LOGIN_OPEN","LOGIN_STATUS"]);
  state="CLOSED";
  await assert.rejects(()=>runner.waitForCorrectionLogin(()=>true),/로그인 창/);
  commands.length=0;
  assert.equal(await runner.waitForCorrectionLogin(()=>false),false);
  assert.deepEqual(commands,[]);
});
