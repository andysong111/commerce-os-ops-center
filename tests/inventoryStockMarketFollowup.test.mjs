import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
const require = createRequire(import.meta.url);
const modules = new Map();
function load(file) {
  const key = path.resolve(file.replace(/\.ts$/, "") + ".ts");
  if (modules.has(key)) return modules.get(key);
  const exports = {};
  modules.set(key, exports);
  const code = ts.transpileModule(readFileSync(key, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const dep = (id) =>
    id.startsWith("@/")
      ? load("src/" + id.slice(2))
      : id.startsWith(".")
        ? load(path.resolve(path.dirname(key), id))
        : require(id);
  new Function("require", "exports", code)(dep, exports);
  return exports;
}
const lib = (name) => load("src/lib/" + name);
const { stockMarketPlan, matchStockProduct } = lib("inventoryStockMarketPlan");
const { stockMarketRows, freshAudit, readMarketList, observedStock, classifyMarketError, transmission } = lib(
  "inventoryStockMarketFollowup",
);
const { advanceMarketAudit, nextMarketStep } = lib("inventoryStockMarketWork");
const { domeObservation } = lib("receiptMarketObservation");
const now = Date.now(),
  sent = now - 120000,
  minute = Math.floor(sent / 60000) * 60000;
const base = { id: "12", key: "119841", mall: "SMALL_00005", code: "GS71", account: "seller" };
const listRow = {
  id: base.id,
  key: base.key,
  code: base.code,
  time: minute,
  option: false,
  flag: "O",
  sale: "품절",
};
const single = { key: base.key, legs: [{ sent, option: false, target: "SOLD_OUT" }] };
const plan = { barcode: "BGG1-1", target: "SOLD_OUT", products: [single], submitted: 1, warnings: 0 };
const variants = async (keys) =>
  keys.map((goodsKey) => ({
    goodsKey,
    optionStatus: "B",
    partnerOptionCode: plan.barcode,
    productSaleStatus: "C",
  }));
const seen = (link, onSale = false) => ({
  link,
  state: "observed",
  checkedAt: new Date().toISOString(),
  onSale,
});
const reader = { links: async () => [base], variants, read: async (l) => seen(l) };
function original(multi = false, status = multi ? "ON_SALE" : "SOLD_OUT") {
  const owner = "stock-job:dispatch",
    key = base.key;
  const common = {
    barcode: plan.barcode,
    matchedGoodsKey: key,
    desiredStatus: status,
    statusAfter: status === "SOLD_OUT" ? "C" : "B",
  };
  const product = "PRODUCT_SALE_STATUS_SEND",
    option = "OPTION_SEND";
  const api = {
    ...common,
    productReceipt: common,
    transmissionKind: multi ? option : product,
    ...(multi ? { optionReceipt: { ...common, optionId: "7" } } : {}),
  };
  const legs = (multi ? [option, product] : [product]).map((transmissionKind, i) => {
    const kind = transmissionKind === option ? "OPTION" : "SINGLE",
      child = owner + "/a21/" + i + "/0";
    const receiptKey = child + ":" + child + ":" + kind + ":" + key;
    return {
      transmissionKind,
      acceptedPopupTabId: i + 1,
      goodsKeys: [key],
      evidence: {
        originalSubmitReceipt: {
          popupTabId: i + 1,
          popupFrameId: 0,
          productKind: kind,
          goodsKeyQuery: key,
          desiredStatus: status,
          submitDispatchMethod: "ORIGINAL_SHOPLING_FUNCTION",
          shoplingSubmitInvoked: true,
          submitConfirmSeen: true,
          submitControlVerified: true,
          targetChecked: true,
          topChecked: true,
          receiptKey,
          assignmentOwnerKey: receiptKey,
          invokedAt: sent + i * 1000,
          payloadCount: 1,
        },
      },
    };
  });
  return {
    outcome: "SUCCEEDED",
    jobId: "stock-job",
    occurredAt: new Date(sent + 5000).toISOString(),
    barcode: plan.barcode,
    desiredStatus: status,
    evidence: {
      code: "SHOPLING_HF102_MARKET_PLAN_ACCEPTED",
      stockPlanComplete: true,
      responsibilityReceiptAccepted: true,
      coalescedTransmission: false,
      coalescedJobIds: [owner],
      dispatchJobId: owner,
      stockStateApiEvidence: [api],
      stockStateGroupReceipts: legs,
    },
  };
}

test("HF102: original popup, dispatch owner and all distinct option/product legs are prerequisites", () => {
  assert.deepEqual(stockMarketPlan(original()), plan);
  const multi = stockMarketPlan(original(true));
  assert.equal(multi.products.length, 1);
  assert.equal(multi.products[0].legs.length, 2);
  assert.equal(multi.submitted, 2);
  for (const change of [
    (s) => (s.outcome = "UNCERTAIN"),
    (s) => (s.evidence.dispatchJobId = "other"),
    (s) => s.evidence.stockStateGroupReceipts.pop(),
    (s) => s.evidence.stockStateGroupReceipts.reverse(),
    (s) => (s.evidence.stockStateGroupReceipts[0].evidence.originalSubmitReceipt.submitConfirmSeen = false),
    (s) => (s.evidence.stockStateGroupReceipts[0].acceptedPopupTabId = 13),
    (s) => (s.evidence.stockStateApiEvidence[0].optionReceipt.barcode = "BAC3-2"),
    (s) => (s.evidence.stockStateApiEvidence[0].productReceipt.statusAfter = "C"),
    (s) => (s.evidence.stockStateGroupReceipts[1].evidence.originalSubmitReceipt.goodsKeyQuery = "1111"),
  ]) {
    const event = original(true);
    change(event);
    assert.equal(stockMarketPlan(event), null);
  }
});

test("exact option requires verified ID, one nonambiguous name and actual availability", () => {
  const p = stockMarketPlan(original(true)),
    item = p.products[0];
  const v = {
    goodsKey: base.key,
    partnerOptionCode: p.barcode,
    optionId: "7",
    optionStatus: "B",
    productSaleStatus: "B",
    selection: [{ title: "색상", value: "빨강" }],
  };
  const product = matchStockProduct(item, p, [v]);
  assert.ok(matchStockProduct(item, p, [v, { ...v, optionId: "8" }]).issue);
  assert.ok(matchStockProduct(item, p, [{ ...v, optionStatus: "C" }]).issue);
  const o = { ...seen(base, true), options: [{ name: "빨강", available: true }] };
  assert.equal(observedStock(o, product), true);
  assert.equal(observedStock(o, single), undefined);
  assert.equal(observedStock({ ...o, options: [...o.options, ...o.options] }, product), undefined);
  assert.equal(observedStock({ ...o, options: [{ name: "빨강", available: false }] }, product), undefined);
  assert.equal(
    observedStock({ ...o, options: [{ name: "빨강", available: false, soldOut: true }] }, product),
    false,
  );
  assert.equal(observedStock({ ...o, options: [] }, product), undefined);
  assert.equal(observedStock({ ...o, onSale: false }, product), undefined);
});

test("A21 rejects duplicate, foreign, stale and wrong-lane evidence and never stores raw failures", () => {
  for (const raw of [
    [listRow, listRow],
    [{ ...listRow, key: "10" }],
    [{ ...listRow, code: "other" }],
    [{ ...listRow, time: now + 70000 }],
    [{ ...listRow, flag: "Y" }],
  ])
    assert.throws(() => readMarketList(raw, [base], [base.key], now));
  for (const change of [
    { time: minute - 60000 },
    { time: minute + 3600000 },
    { option: true },
    { sale: "판매중" },
  ])
    assert.equal(transmission(single, { ...listRow, ...change }, freshAudit()).cause, "stale");
  const row = readMarketList(
    [{ ...listRow, flag: "X", failure: "access_token expired: sensitive" }],
    [base],
    [base.key],
    now,
  )[0];
  assert.equal(row.cause, "auth");
  assert.doesNotMatch(JSON.stringify(row), /sensitive/);
  assert.equal(classifyMarketError("일시적 응답 지연"), "transient");
  assert.equal(classifyMarketError("카테고리 필수값"), "policy");
});

// 2026-12-20 A21 distribution per original goods key. No live account or listing identifiers.
const incident = {
  "BAC3-2": {
    120017: { ok: 9, auth: 1 },
    120018: { auth: 1, ok: 3 },
    120019: { auth: 1, ok: 3 },
    120020: { retired: 1, notFound: 1 },
    120021: { lotte: 1, deleted: 1, ok: 9 },
    120022: { ok: 4 },
  },
  "BAG4-1": {
    119607: { ok: 9, auth: 1 },
    119608: { auth: 1, ok: 3 },
    119609: { auth: 1, ok: 3 },
    119625: { retired: 1, notFound: 1 },
    119635: { ok: 11 },
    119640: { ok: 4 },
  },
  "BCH7-1": {
    118042: { ok: 9, absentT: 1, auth: 1 },
    118043: { notFound: 1, auth: 1, ok: 3 },
    118044: { notFound: 1, auth: 1, ok: 3 },
    118084: { retired: 1, notFound: 1, ok: 1 },
    118112: { lotte: 1, deleted: 1, ok: 9 },
    118126: { auction: 1, ok: 3 },
    122835: { ok: 5 },
    122837: { ok: 3 },
    122838: { ok: 2 },
    122839: { ok: 1 },
    122840: { noCode: 1, ok: 9 },
    122841: { ok: 4 },
  },
  "BGG1-1": {
    119841: { ok: 9, auth: 1 },
    119842: { auth: 1, ok: 3 },
    119843: { auth: 1, ok: 3 },
    119844: { retired: 1, ok: 1 },
    119845: { absentA: 1, lotte: 1, ok: 10 },
    119846: { ok: 4 },
    120644: { noCode: 1, expired: 1, ok: 9 },
    121111: { toss: 1 },
  },
};
const cases = {
  ok: ["00005"],
  retired: ["00069"],
  absentA: ["00112"],
  absentT: ["00179"],
  auth: ["00165", "[701] 로그인이 실패되었습니다. 아이디/패스워드 확인바랍니다."],
  deleted: ["00005", "무실적클렌징 삭제상품입니다."],
  noCode: ["00005", "쇼핑몰 상품코드가 없습니다."],
  lotte: ["00130", "요청하신 상품이 존재하지 않습니다."],
  toss: ["00194", "존재하지 않는 상품입니다."],
  notFound: ["00069", "해당 상품이 쇼핑몰에서 검색되지 않습니다."],
  expired: ["00191", "access_token is expired"],
  auction: ["00001", "1.0 상품이거나 상품번호가 오류입니다."],
};
test("12/20 four B-codes: 182 links = 149 O + 27 X + 6 outside list, including 3 without market code", () => {
  const all = [];
  const submitted = { "BGG1-1": 46, "BAG4-1": 34, "BCH7-1": 62, "BAC3-2": 34 };
  const linked = { "BGG1-1": 48, "BAG4-1": 35, "BCH7-1": 64, "BAC3-2": 35 };
  let total = 0;
  for (const [barcode, keys] of Object.entries(incident)) {
    const a = freshAudit(),
      raw = [];
    for (const [key, hist] of Object.entries(keys)) {
      a.products.push({ ...single, key });
      for (const [label, n] of Object.entries(hist))
        for (let i = 0; i < n; i++) {
          const id = String(a.links.length + 1);
          const [mall, failure] = cases[label];
          const link = {
            ...base,
            id,
            key,
            account: label === "retired" ? "sns@276588" : "seller",
            code: ["toss", "noCode"].includes(label) ? "" : id + "99",
            mall: "SMALL_" + mall,
          };
          a.links.push(link);
          if (failure || label === "ok")
            raw.push({ ...listRow, id, key, code: link.code || id, flag: failure ? "X" : "O", failure });
        }
    }
    a.list = readMarketList(raw, a.links, Object.keys(keys), now);
    a.listAt = now;
    a.listTries = 3;
    a.observations = a.links.map((link) => ({
      link,
      state: "unavailable",
      checkedAt: new Date(now).toISOString(),
    }));
    const event = original();
    event.barcode = barcode;
    const e = event.evidence,
      api = e.stockStateApiEvidence[0],
      leg = e.stockStateGroupReceipts[0];
    const proof = leg.evidence.originalSubmitReceipt;
    e.stockStateApiEvidence = Object.keys(keys).map((matchedGoodsKey) => ({
      ...api,
      barcode,
      matchedGoodsKey,
      productReceipt: { ...api.productReceipt, barcode, matchedGoodsKey },
    }));
    leg.goodsKeys = Object.keys(keys);
    proof.payloadCount = submitted[barcode];
    proof.goodsKeyQuery = leg.goodsKeys.join(",");
    proof.receiptKey = proof.assignmentOwnerKey = proof.receiptKey.replace(
      /:SINGLE:\d+$/,
      ":SINGLE:" + proof.goodsKeyQuery,
    );
    const verified = stockMarketPlan(event);
    assert.equal(verified.submitted, a.list.length);
    assert.equal(a.links.length, linked[barcode]);
    total += verified.submitted;
    all.push(...stockMarketRows(verified, a));
  }
  assert.equal(new Set(all.map((r) => r.key)).size, 32);
  assert.equal(all.length, 182);
  assert.equal(total, 176);
  assert.equal(all.length - total, 6);
  assert.equal(all.filter((r) => r.result === "성공").length, 149);
  assert.equal(all.filter((r) => r.result === "실패").length, 27);
  assert.equal(all.filter((r) => r.result === "목록 없음").length, 6);
  assert.equal(all.filter((r) => !r.code).length, 3);
  assert.equal(all.filter((r) => r.group === "excluded").length, 5);
  assert.equal(all.filter((r) => r.cause === "auth").length, 12);
  assert.equal(all.filter((r) => r.cause === "deleted").length, 2);
  assert.equal(all.filter((r) => r.cause === "absent").length, 2);
  assert.equal(all.filter((r) => r.group === "verified").length, 0);
});

test("Step 6: a failed write with a matching storefront remains a warning; stale stock clears only after a read", async () => {
  let a = await advanceMarketAudit(plan, freshAudit(), now, reader);
  assert.equal(nextMarketStep(plan, a, now).kind, "list");
  const fail = await advanceMarketAudit(plan, a, now, reader, {
    rows: [{ ...listRow, flag: "X", failure: "로그인 실패" }],
  });
  const warning = stockMarketRows(plan, await advanceMarketAudit(plan, fail, now, reader))[0];
  assert.equal(warning.offer, "품절");
  assert.equal(warning.group, "manual");
  assert.equal(warning.cause, "auth");
  a = await advanceMarketAudit(plan, a, now, reader, { rows: [listRow] });
  const wrong = await advanceMarketAudit(plan, a, now, { ...reader, read: async (l) => seen(l, true) });
  assert.equal(stockMarketRows(plan, wrong)[0].group, "auto");
  const at = nextMarketStep(plan, wrong, now).at;
  assert.equal(nextMarketStep(plan, wrong, at - 1).kind, "wait");
  const ok = await advanceMarketAudit(plan, wrong, at, {
    ...reader,
    read: async (l) => ({ ...seen(l), checkedAt: new Date(at).toISOString() }),
  });
  assert.equal(stockMarketRows(plan, ok)[0].group, "verified");
  assert.equal(nextMarketStep(plan, ok, at).kind, "done");
  assert.equal(ok.attempts[base.id], 2);
  const noRows = await advanceMarketAudit(plan, freshAudit(), now, { ...reader, links: async () => [] });
  assert.equal(stockMarketRows(plan, noRows)[0].cause, "empty");
});

test("do not infer sold out from hidden, unavailable, discontinued or unowned offers; stop on market throttling", async () => {
  const l = { ...base, mall: "SMALL_00069", code: "1111" },
    checked = new Date().toISOString();
  const data = {
    basis: { no: l.code, status: "판매중" },
    seller: { id: l.account },
    price: { dome: 4000 },
    qty: { domeUnit: 1, inventory: 0 },
    channel: { dome: true },
  };
  assert.equal(observedStock(domeObservation(l, { data }, checked), single), false);
  for (const body of [
    { data: { ...data, seller: { id: "other" } } },
    { data: { ...data, channel: { dome: false } } },
    { result: false, error: "구매할 수 없는 상품 입니다." },
  ])
    assert.equal(observedStock(domeObservation(l, body, checked), single), undefined);
  const x = { ...base, id: "22" };
  const a = { ...freshAudit(), links: [base, x], products: [single], listAt: now, listTries: 3 };
  const holds = {};
  let reads = 0;
  const io = {
    ...reader,
    read: async (link) => {
      reads++;
      return { ...seen(link), state: "unavailable", holdMarket: true };
    },
  };
  const b = await advanceMarketAudit(plan, a, now, io, undefined, holds);
  assert.equal(reads, 1);
  assert.ok(holds[base.mall] > now);
  assert.equal(nextMarketStep(plan, b, now).kind, "done");
  await advanceMarketAudit(plan, a, now, io, undefined, holds);
  assert.equal(reads, 1);
  await assert.rejects(
    advanceMarketAudit(plan, a, now, { ...reader, read: async (l) => seen({ ...l, account: "wrong" }) }),
    /다릅니다/,
  );
});

test("bounded retries and incomplete A21 never infer a missing listing from a failed search", async () => {
  let a = await advanceMarketAudit(plan, freshAudit(), now, reader);
  const unavailable = await advanceMarketAudit(plan, a, now, reader, { error: "login" });
  assert.equal(stockMarketRows(plan, unavailable)[0].result, "미조회");
  a.observations = [seen(base)];
  for (let n = 0; n < 3; n++) {
    const at = a.listNext ?? now;
    a = await advanceMarketAudit(plan, a, at, reader, { rows: [] });
    if (n < 2) assert.equal(nextMarketStep(plan, a, at).kind, "wait");
  }
  assert.equal(nextMarketStep(plan, a, now).kind, "done");
  assert.equal(stockMarketRows(plan, a)[0].group, "manual");
});

const mock = (name, m) => modules.set(path.resolve("src/lib/" + name + ".ts"), m);
mock("inventoryStockControl", { SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE: "SYNC" });
for (const name of [
  "supabase/admin",
  "receiptUniverseMarkets",
  "shopling/shoplingReadClient",
  "shopling/shoplingOptionStatus",
])
  mock(name, {});
const { marketBoard, updateMarketBoard } = lib("inventoryStockMarketStore");

function fakeDb() {
  const source = original();
  const records = [
    {
      id: "a",
      status: "SUCCEEDED",
      operation_type: "SYNC",
      input_snapshot: source,
      started_at: source.occurredAt,
    },
  ];
  function field(row, path) {
    return path.split(/->>?/).reduce((o, k) => o?.[k], row);
  }
  return {
    records,
    from(table) {
      assert.equal(table, "commerce_operation_runs");
      let action,
        body,
        cols,
        limit = Infinity;
      const checks = [];
      return {
        eq(k, v) {
          checks.push((r) => field(r, k) === v);
          return this;
        },
        gt(k, v) {
          checks.push((r) => r[k] > v);
          return this;
        },
        in(k, v) {
          checks.push((r) => v.includes(r[k]));
          return this;
        },
        order() {
          return this;
        },
        limit(v) {
          limit = v;
          return this;
        },
        select(v) {
          cols = v;
          return this;
        },
        upsert(row, opt) {
          assert.ok(opt.ignoreDuplicates);
          action = "insert";
          body = row;
          return this;
        },
        update(value) {
          action = "update";
          body = value;
          return this;
        },
        then(resolve, reject) {
          try {
            let data = records
              .filter((r) => checks.every((f) => f(r)))
              .sort((a, b) => b.started_at?.localeCompare(a.started_at) ?? 0)
              .slice(0, limit);
            if (action === "insert") {
              assert.ok(body.operation_type.startsWith("INVENTORY_STOCK_MARKET_CHECK"));
              data = [];
              if (!records.some((r) => r.source_event_id === body.source_event_id)) {
                const fresh = { ...structuredClone(body), id: String(records.length) };
                records.push(fresh);
                data = [fresh];
              }
            }
            if (action === "update")
              for (const r of data) {
                assert.notEqual(r.operation_type, "SYNC");
                Object.assign(r, structuredClone(body));
              }
            resolve({
              error: null,
              data: data.map((r) =>
                Object.fromEntries(
                  cols.split(",").map((piece) => {
                    const [key, raw = key] = piece.split(":");
                    return [key, structuredClone(field(r, raw))];
                  }),
                ),
              ),
            });
          } catch (e) {
            reject(e);
          }
        },
      };
    },
  };
}

test("persist each slice, acquire a single lease across tabs, preserve original event, reject stale or opposite target", async () => {
  const db = fakeDb(),
    initial = structuredClone(db.records[0]);
  const [first] = await marketBoard(db);
  const cmd = { id: first.id, barcode: first.barcode, revision: 0, action: "advance" };
  let calls = 0;
  const io = {
    ...reader,
    links: async () => {
      calls++;
      return [base];
    },
  };
  const twin = await Promise.allSettled([updateMarketBoard(db, cmd, io), updateMarketBoard(db, cmd, io)]);
  assert.equal(twin.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(calls, 1);
  const [resume] = await marketBoard(db);
  assert.equal(resume.step.kind, "list");
  await assert.rejects(updateMarketBoard(db, cmd, io), /STALE/);
  const second = await updateMarketBoard(
    db,
    { ...cmd, revision: resume.revision, list: { rows: [{ ...listRow, flag: "X", failure: "로그인 실패" }] } },
    io,
  );
  assert.equal(second.step.kind, "public");
  const third = await updateMarketBoard(db, { ...cmd, revision: second.revision }, io);
  assert.equal(third.step.kind, "done");
  assert.equal(third.rows[0].group, "manual");
  const review = { ...cmd, revision: third.revision, action: "mark", state: "reviewed", link: base.id };
  await assert.rejects(updateMarketBoard(db, { ...review, link: "999" }, io), /STALE/);
  await updateMarketBoard(db, review, io);
  const [saved] = await marketBoard(db);
  assert.equal(saved.rows[0].group, "manual");
  assert.equal(saved.rows[0].mark.state, "reviewed");
  assert.deepEqual(db.records[0], initial);
  db.records.push({
    ...initial,
    id: "new",
    started_at: new Date().toISOString(),
    input_snapshot: { ...initial.input_snapshot, desiredStatus: "ON_SALE", outcome: "STARTED" },
  });
  await assert.rejects(updateMarketBoard(db, { ...review, revision: saved.revision }, io), /STALE/);
  assert.equal((await marketBoard(db)).length, 0);
  assert.equal(calls, 1);
});

test("a delayed A21 retry resumes after reload without repeat link or public operations", async () => {
  const db = fakeDb(),
    cmd = { id: "a", barcode: plan.barcode, revision: 0, action: "advance" };
  await updateMarketBoard(db, cmd, reader);
  await updateMarketBoard(db, { ...cmd, revision: 1, list: { rows: [] } }, reader);
  const v = await updateMarketBoard(db, { ...cmd, revision: 2 }, reader);
  assert.equal(v.step.kind, "wait");
  const time = Date.now;
  try {
    Date.now = () => v.step.at + 500;
    const [resume] = await marketBoard(db);
    assert.equal(resume.step.kind, "list");
    const done = await updateMarketBoard(
      db,
      { ...cmd, revision: v.revision, list: { rows: [listRow] } },
      { read: () => assert.fail("no repeat read"), links: () => assert.fail("no repeat link query") },
    );
    assert.equal(done.step.kind, "done");
    assert.equal(done.rows[0].group, "verified");
  } finally {
    Date.now = time;
  }
});

test("readback route rejects off-origin, arbitrary listing URLs, invalid identifiers and unknown commands before DB access", async () => {
  mock("opsLoginBypass", { isSameOriginOpsRequest: (req) => req.headers.get("origin") === "https://ops.test" });
  const route = load("src/app/api/inventory-stock-control/market-check/route");
  const send = (body, same = true) =>
    route.POST(
      new Request("https://ops.test/", {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          "content-type": "application/json",
          "x-stock-check": "1",
          origin: same ? "https://ops.test" : "https://bad.test",
        },
      }),
    );
  assert.equal((await send({}, false)).status, 403);
  assert.equal(
    (await send({ barcode: "BAG4-1", action: "delete", id: "a".repeat(36), revision: 0 })).status,
    400,
  );
  assert.equal((await send({ barcode: "https://elsewhere", action: "advance" })).status, 400);
});

test("partial, unconfirmed and legacy results are manageable without ever probing or replaying an unverified plan", async () => {
  for (const [outcome, code, cause] of [
    ["UNCERTAIN", "SHOPLING_HF102_PARTIAL_OR_UNCERTAIN", "partial"],
    ["FAILED", "STOCK_SYNC_START_FAILED", "before"],
    ["FAILED", "HF86_TRUSTED_CLICK_POPUP_TIMEOUT", "receipt"],
    ["SUCCEEDED", "SHOPLING_PROCESSING_SCREEN_ACCEPTED_HF58", "legacy"],
  ]) {
    const db = fakeDb();
    const s = db.records[0].input_snapshot;
    s.outcome = outcome;
    s.evidence.code = code;
    const [v] = await marketBoard(db);
    assert.equal(v.step.kind, "held");
    assert.equal(v.rows[0].cause, cause);
    const cmd = { id: v.id, barcode: v.barcode, action: "advance", revision: 0 };
    await assert.rejects(updateMarketBoard(db, cmd, reader), /STALE/);
    const view = await updateMarketBoard(
      db,
      { ...cmd, action: "mark", link: "key-접수", state: "working" },
      reader,
    );
    assert.equal(view.rows[0].mark.state, "working");
    assert.equal(view.rows[0].group, "manual");
  }
});

test("a final product success cannot conceal an option failure, pending option, or unverified leg", () => {
  const p = stockMarketPlan(original(true)).products[0];
  const r = { ...listRow, sale: "판매중", time: Math.floor(p.legs.at(-1).sent / 60000) * 60000 };
  assert.equal(transmission(p, { ...r, optionFlag: "X" }, freshAudit()).cause, "partial");
  assert.equal(transmission(p, r, freshAudit()).cause, "pending");
  assert.equal(transmission(p, { ...r, optionFlag: "O" }, freshAudit()).cause, undefined);
});
