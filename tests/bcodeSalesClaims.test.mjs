import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadPurchaseCycleModule as load } from "./helpers/purchaseCycleHarness.mjs";

const normalize = load("src/lib/shopling/shoplingNormalize.ts");
const core = load("src/lib/bcodeSalesClaims.ts", {
  "@/lib/shopling/shoplingNormalize": normalize,
});
const compare = load("src/lib/bcodeSalesClaimsComparison.ts", {
  "@/lib/bcodeSalesClaims": core,
});
const { buildBcodeLabelCatalog, withBcodeProductLabels } = load(
  "src/lib/bcodeSalesClaimsLabels.ts",
  {
    "node:fs/promises": fs.promises,
    "node:path": path,
    "@/lib/bcodeSalesClaimsReport": { bcodeAnalyticsAccountKey: () => "test" },
    "@/lib/productDecisionLiveRefresh": {
      loadProductPlanningSnapshot: async () => ({
        generatedAt: "2026-12-03T00:00:00Z",
        products: [
          {
            barcode: "BAB5-1",
            modelNo: "AAA001",
            productName: "물통커버",
            optionName: "나뭇잎",
          },
        ],
      }),
    },
  },
);

test("a split listing labelled 단품 uses the exact master option for the historical report, display and search", async () => {
  const old = {
    products: { "BAB5-1": "별도 판매 상세명 · 단품", "BAB5-2": "다른 판매명" },
    days: ["BAB5-1", "BAB5-2"].map((bcode) => ({
      bcode,
      day: "2026-11-01",
      ...core.emptyMetrics(),
      returns: 1,
    })),
  };
  const enriched = await withBcodeProductLabels(old);
  assert.equal(enriched.days, old.days);
  assert.equal(old.productLabels, undefined);
  const rows = compare.comparisonSkus([enriched], "day");
  const sort = { key: "bcode", direction: "ascending" };
  assert.equal(
    compare.sortedComparisonRows(rows, "나뭇잎 물통커버", sort)[0]?.bcode,
    "BAB5-1",
  );
  assert.equal(
    compare.sortedComparisonRows(rows, "aaa001 나뭇잎", sort).length,
    1,
  );
  assert.equal(compare.sortedComparisonRows(rows, "단품", sort).length, 0);
  assert.equal(rows[1].label, undefined);
  assert.equal(compare.sortedComparisonRows(rows, "bab5-2", sort).length, 1);
  const duplicates = ["가", "나"].map((optionName) => ({
    barcode: "BAB5-1",
    modelNo: "AAA001",
    productName: "물통커버",
    optionName,
  }));
  assert.equal(
    buildBcodeLabelCatalog(duplicates, enriched.productLabelsAsOf).labels.size,
    0,
  );
});

test("all comparison columns toggle both directions, sort numerically across all rows, and keep unresolved names last", () => {
  const codes = ["BAB10-1", "BAB2-1", "BAB1-1"];
  const values = [100, 9, 0];
  const rows = codes.map((bcode, i) => ({
    bcode,
    label:
      i < 2
        ? { modelName: ["나", "가"][i], optionName: ["10호", "2호"][i] }
        : undefined,
    metrics: Object.fromEntries(
      Object.keys(core.emptyMetrics()).map((k) => [k, values[i]]),
    ),
  }));
  for (const [key] of [...compare.identityColumns, ...compare.metricColumns]) {
    const asc = { key, direction: "ascending" },
      desc = compare.nextComparisonSort(asc, key);
    assert.equal(desc.direction, "descending");
    assert.equal(compare.nextComparisonSort(desc, key).direction, "ascending");
    const sorted = (direction) =>
      Array.from(
        compare.sortedComparisonRows(rows, "", { key, direction }),
        (r) => r.bcode,
      );
    if (key === "optionName" || key === "modelName") {
      assert.deepEqual(sorted("ascending"), [codes[1], codes[0], codes[2]]);
      assert.deepEqual(sorted("descending"), [codes[0], codes[1], codes[2]]);
    } else {
      assert.deepEqual(sorted("ascending"), [codes[2], codes[1], codes[0]]);
      assert.deepEqual(sorted("descending"), codes);
    }
  }
});
test("portfolio includes every SKU reaching the monthly floor, not the period sum or the first table page", () => {
  const fact = (bcode, day, grossKrw, returns = 0) => ({
    ...core.emptyMetrics(),
    bcode,
    day,
    grossKrw,
    returns,
  });
  const month = (value, through, days) => ({
    month: value,
    through,
    days,
    products: {},
    quality: { ordersRead: days.length, claimsRead: 0 },
  });
  const codes = Array.from({ length: 20 }, (_, i) => "BCA1-" + (i + 1));
  const oct = month("2026-10", "2026-10-31", [
    ...codes.map((code) => fact(code, "2026-10-01", 60000)),
    fact(codes[19], "2026-10-02", 40000),
  ]);
  const nov = month("2026-11", "2026-11-30", [
    ...codes.map((code) => fact(code, "2026-11-01", 60000)),
    fact("BCA2-1", "2026-11-01", 0, 3),
  ]);
  const dec = month("2026-12", "2026-12-03", []);
  const reports = [oct, nov, dec];
  const all = compare.comparisonSkus(reports, "month");
  const sort = { key: "grossKrw", direction: "descending" };
  const list = (min) => compare.sortedComparisonRows(all, "", sort, min);
  assert.equal(list(0).length, 21);
  assert.equal(list(0).at(-1).metrics.returns, 3);
  assert.equal(list(100000).length, 1);
  const [qualifies] = list(100000);
  assert.equal(qualifies.bcode, codes[19]);
  assert.equal(qualifies.metrics.grossKrw, 160000);
  assert.equal(qualifies.periods.get("2026-10").grossKrw, 100000);
  assert.equal(list(100001).length, 0);
  assert.equal(compare.comparisonPeriods(reports, "month")[2].noRecords, true);
  assert.equal(compare.comparisonPeriods([dec], "day").length, 3);
  const daily = compare
    .comparisonSkus([oct], "day")
    .find((row) => row.bcode === codes[19]);
  assert.equal(daily.periods.get("2026-10-02").grossKrw, 40000);
  assert.equal(daily.peakMonthlyGrossKrw, 100000);
});

test("monthly floor accepts exact won precision in ten-thousand won units", () => {
  for (const [input, expected] of [
    ["", 0],
    ["0", 0],
    ["30", 300000],
    [".5", 5000],
    ["1,000.0001", 10000001],
    ["0.0001", 1],
    ["12.3", 123000],
  ]) {
    assert.equal(compare.minimumSalesKrw(input), expected);
  }
  for (const invalid of [
    "-5",
    "NaN",
    "10만원",
    "1e2",
    "0.00001",
    "1,00",
    "999999999999999999",
  ]) {
    assert.equal(compare.minimumSalesKrw(invalid), null);
  }
});

test("calendar weeks span year and month ends, clip to observed dates and preserve missing coverage", () => {
  const month = (m, end, facts, read) => ({
    month: m,
    through: end,
    products: {},
    quality: { ordersRead: read, claimsRead: 0 },
    days: facts.map(([day, value]) => ({
      ...core.emptyMetrics(),
      day,
      bcode: "BAC4-1",
      grossKrw: value,
      returns: 1,
    })),
  });
  const dec = month(
    "2025-12",
    "2025-12-31",
    [
      ["2025-12-28", 10],
      ["2025-12-31", 30],
    ],
    2,
  );
  const jan = month(
    "2026-01",
    "2026-01-06",
    [
      ["2026-01-01", 40],
      ["2026-01-04", 20],
      ["2026-01-05", 50],
    ],
    3,
  );
  const reports = [dec, jan];
  for (const interval of ["day", "week", "month"]) {
    const [row] = compare.comparisonSkus(reports, interval);
    assert.equal(row.metrics.grossKrw, 150);
    assert.equal(row.peakMonthlyGrossKrw, 110);
    const periods = compare.comparisonPeriods(reports, interval);
    assert.equal(
      periods.reduce(
        (n, p) => n + (row.periods.get(p.label)?.grossKrw ?? 0),
        0,
      ),
      150,
    );
    assert.equal(
      periods.reduce((n, p) => n + (row.periods.get(p.label)?.returns ?? 0), 0),
      5,
    );
    assert.equal(periods.length, { day: 37, week: 6, month: 2 }[interval]);
    if (interval === "week") {
      const cross = periods.find((p) => p.label === "2025-12-29");
      assert.equal(cross.start, "2025-12-29");
      assert.equal(cross.end, "2026-01-04");
      assert.equal(row.periods.get(cross.label).grossKrw, 90);
      assert.equal(periods.at(-1).end, "2026-01-06");
    }
  }
  const emptyDec = month("2025-12", "2025-12-31", [], 0);
  const weeks = compare.comparisonPeriods([emptyDec, jan], "week");
  assert.equal(weeks[0].noRecords, true);
  assert.equal(weeks.at(-2).partialRecords, true);
  assert.equal(weeks.at(-2).noRecords, false);
  assert.equal(weeks.at(-1).partialRecords, false);
  assert.equal(compare.comparisonPeriods([jan], "week")[0].start, "2026-01-01");
  assert.equal(
    compare.comparisonPeriods([month("2024-02", "2024-02-29", [], 0)], "day")
      .length,
    29,
  );
});

const xml = load("src/lib/shopling/shoplingReadClient.ts", {
  "@/lib/shopling/simpleXml": load("src/lib/shopling/simpleXml.ts"),
  "@/lib/shopling/shoplingTlsTransport": {},
});
const collection = load("src/lib/bcodeSalesClaimsCollection.ts", {
  "@/lib/bcodeSalesClaims": core,
  "@/lib/shopling/shoplingReadClient": xml,
});
const { readOrCollectMonth } = load("src/lib/bcodeSalesClaimsReport.ts", {
  "node:fs/promises": fs.promises,
  "node:path": path,
  "@/lib/bcodeSalesClaims": core,
  "@/lib/bcodeSalesClaimsCollection": collection,
  "@/lib/shopling/shoplingReadClient": xml,
  "@/lib/supabase/admin": {},
});
const range = { start: "2024-02-01", end: "2024-02-29" };
const at = "2024-03-01T01:00:00.000Z";
const product = {
  goods_key: "23",
  optId: "45",
  optPtnOptCd: "BBC4-3",
  prod_nm: "상품",
  ptn_goods_cd: "BBC4-2h",
};
const sibling = { ...product, optId: "46", optPtnOptCd: "BBC4-2" };
const order = {
  ord_no: "8",
  prod_id: "23",
  opt_id: "45",
  ord_tp: "주문",
  i_dt: "20240201120000",
  mall_ord_cnt: "2",
  mall_unit_price: "100",
  mall_pay_amt: "35000",
  ptn_goods_cd: "BBC4-2h",
};
const claim = {
  claim_key: "6",
  ord_no: "8",
  prod_id: "23",
  i_dt: "20240203120000",
  mall_claim_tp: "반품완료",
  ord_status: "반품수거완료",
  claim_status: "발송준비",
};
const report = (
  o = [order],
  c = [claim],
  products = [product, sibling],
  older = [],
) => core.buildAnalyticsMonth(range, o, c, products, older, at);
const byCode = (r) =>
  r.days.reduce((m, d) => core.sumMetrics(m, d), core.emptyMetrics());

test("mapped option wins over the parent location; count management numbers once, never repeat a basket payment", () => {
  const result = report(
    [order, order, { ...order, ord_no: "9", ord_tp: "교환주문" }],
    [claim, claim],
  );
  const m = byCode(result);
  assert.deepEqual(Object.keys(result.products), ["BBC4-3"]);
  assert.equal(m.grossKrw, 200);
  assert.equal(m.orderUnits, 2);
  assert.equal(m.returns, 1);
  assert.equal(m.completedClaims, 1);
  assert.equal(result.quality.duplicateOrders, 1);
  assert.equal(result.quality.duplicateClaims, 1);
  assert.equal(result.quality.excludedOrderTypes, 1);
  assert.doesNotMatch(JSON.stringify(result), /ord_no|claim_key|mall_pay_amt/);
});
test("conflicting option codes, unknown siblings and mismatched original goods cannot be assigned another B-code", () => {
  const o = { ...order, mall_ptn_opt_cd: "BBC4-2" };
  assert.equal(report([o]).quality.unmatchedOrders, 1);
  assert.equal(report([o]).quality.unmatchedClaims, 1);
  assert.equal(
    report([], [claim], [product, { ...sibling, optPtnOptCd: "" }]).quality
      .unmatchedClaims,
    1,
  );
  assert.equal(
    report([order], [{ ...claim, prod_id: "99" }]).quality.unmatchedClaims,
    1,
  );
  assert.equal(report([], [claim], [product]).days[0].bcode, "BBC4-3");
});
test("receipt outside original order month joins exactly once and missing prices stay visible", () => {
  const r = report(
    [{ ...order, ord_no: "10", mall_unit_price: "" }],
    [claim],
    [product, sibling],
    [{ ...order, i_dt: "20240131150000" }],
  );
  assert.equal(byCode(r).returns, 1);
  assert.equal(byCode(r).orderLines, 1);
  assert.equal(byCode(r).unpricedLines, 1);
  assert.equal(byCode(r).grossKrw, 0);
});
test("claim type and completion use source evidence; unknown and conflicting types remain other", () => {
  const c = ["취소 요청", "교환접수", "", "반품"].map((s, i) => ({
    ...claim,
    claim_key: String(i + 1),
    mall_claim_tp: s,
    ord_status: i === 3 ? "교환접수" : "",
    claim_status: "발송준비",
  }));
  const m = byCode(report([order], c));
  assert.deepEqual(
    [m.cancellations, m.exchanges, m.other, m.completedClaims],
    [1, 1, 2, 0],
  );
});
test("invalid dates, conflicting IDs and partial XML do not produce a monthly snapshot", () => {
  assert.throws(() => report([{ ...order, i_dt: "20240301" }]), /RANGE/);
  assert.throws(() => report([{ ...order, i_dt: "20240230" }]), /DATE/);
  assert.throws(
    () => report([order, { ...order, mall_ord_cnt: "3" }]),
    /CONFLICTING/,
  );
  assert.throws(() => report([], [{ ...claim, claim_key: "" }]), /ID_MISSING/);
  const body = "<rspns><apiOrdGatherRst><cnt>1</cnt></apiOrdGatherRst></rspns>";
  assert.throws(
    () => xml.parseShoplingReadResponse("orders", body, true),
    /COUNT_MISMATCH/,
  );
  assert.equal(
    xml.parseShoplingReadResponse("orders", body.replace(">1<", ">0<"), true)
      .length,
    0,
  );
});
test("calendar months, leap years and KST midnight cover all twelve real months", () => {
  assert.equal(core.kstDay(new Date("2024-02-29T15:00:00Z")), "2024-03-01");
  assert.equal(core.monthRange("2024-02", "2024-03-01").end, "2024-02-29");
  assert.equal(core.monthRange("2024-03", "2024-03-01").end, "2024-03-01");
  assert.throws(() => core.monthRange("2024-04", "2024-03-01"));
  assert.throws(() => core.monthRange("2024-13", "2024-03-01"));
  assert.equal(core.periodMonths("2024-02", 12)[0], "2023-03");
});
test("monthly collection uses seven-day windows and stops prior order lookups when all originals match", async () => {
  const calls = [];
  const result = await collection.collectAnalyticsMonth(
    {
      readRanges: async (resource, ranges) => {
        assert.equal(resource, "orders");
        assert.equal(ranges.length, 5);
        assert.equal(ranges.at(-1).end, "2024-02-29");
        return [];
      },
      read: async (resource, r) => {
        calls.push(resource);
        return resource === "claims"
          ? [claim]
          : [{ ...order, i_dt: r.end.replaceAll("-", "") }];
      },
      readProductsByIds: async (ids) => {
        assert.equal(ids.join(","), "23");
        return [product, sibling];
      },
    },
    range,
  );
  assert.deepEqual(calls, ["claims", "orders"]);
  assert.equal(byCode(result).orderUnits, 0);
  assert.equal(byCode(result).returns, 1);
});
test("verified monthly archives survive upstream failure or shrink; newer concurrent snapshots win", async () => {
  const r = report();
  let row = null,
    writes = 0;
  const store = {
    read: async () => row,
    save: async (v) => {
      row = v;
      writes++;
    },
  };
  await readOrCollectMonth(store, "2024-02", new Date(at), async () => r);
  assert.equal(writes, 1);
  await readOrCollectMonth(store, "2024-02", new Date(at), () =>
    assert.fail("already fresh"),
  );
  const later = new Date("2024-03-04T00:00:00Z");
  await assert.rejects(
    () =>
      readOrCollectMonth(store, "2024-02", later, async () => report([], [])),
    /SHRANK/,
  );
  await assert.rejects(
    () =>
      readOrCollectMonth(store, "2024-02", later, async () => {
        throw Error("network");
      }),
    /network/,
  );
  assert.equal(writes, 1);
  let reads = 0;
  const newer = {
    started_at: "2024-03-05T00:00:00Z",
    report: { ...r, collectedAt: "2024-03-05T00:00:00Z" },
  };
  const raced = await readOrCollectMonth(
    {
      read: async () => (++reads === 1 ? row : newer),
      save: async () => assert.fail("stale write"),
    },
    "2024-02",
    later,
    async () => r,
  );
  assert.equal(raced.collectedAt, newer.report.collectedAt);
});

test("PostgREST UTC offsets and ISO Z represent the same persisted collection", async () => {
  let persisted = null;
  const result = await readOrCollectMonth(
    {
      read: async () => persisted,
      save: async (row) => {
        persisted = {
          ...row,
          started_at: row.started_at.replace("Z", "+00:00"),
        };
      },
    },
    "2024-02",
    new Date(at),
    async () => report(),
  );
  assert.equal(result.month, "2024-02");
});

test("hosted sales reports require a verified operator before any source access", async () => {
  let user = null,
    reads = 0;
  const req = new Request(
    "https://ops.example/api/bcode-sales-claims?month=2024-02",
  );
  const route = load(
    "src/app/api/bcode-sales-claims/route.ts",
    {
      "@/lib/bcodeSalesClaims": core,
      "@/lib/bcodeSalesClaimsLabels": {
        withBcodeProductLabels: async (report) => report,
      },
      "@/lib/bcodeSalesClaimsReport": {
        loadBcodeSalesClaimsMonth: async () => {
          reads++;
          return report();
        },
      },
      "@/lib/opsLoginBypass": load("src/lib/opsLoginBypass.ts"),
      "@/lib/supabase/currentUser": {
        getOpsCurrentUser: async () => ({ user }),
      },
    },
    {
      process: {
        env: { NODE_ENV: "production", OPS_OWNER_EMAILS: "ops@example.test" },
      },
    },
  );
  assert.equal((await route.GET(req)).status, 401);
  user = { email: "unlisted@example.test" };
  assert.equal((await route.GET(req)).status, 403);
  assert.equal(reads, 0);
  user = { email: "ops@example.test" };
  const allowed = await route.GET(req);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("cache-control"), "private, no-store");
  assert.equal(reads, 1);
});
