import assert from "node:assert/strict";
import test from "node:test";
import { buildProductLaunchStockStatusIndex } from "../src/lib/productLaunchStockAvailability.ts";
import { queryProductLaunchStockAwareSnapshotPage } from "../src/lib/productLaunchStockAwarePage.ts";
import { buildProductLaunchListIndex } from "../src/lib/productLaunchTrackerListSnapshot.ts";

function summary(modelNumber, details) {
  return {
    id: modelNumber, modelNumber, productName: modelNumber, searchText: modelNumber.toLowerCase(),
    overallStatus: "진행 중", stages: {}, readiness: { ready: true }, ...details,
  };
}
const index = buildProductLaunchListIndex({ summaries: [
  summary("AAA030", { optionLocations: [
    { label: "화이트 40cm", barcode: "BDE1-2" },
    { label: "블랙40cm", barcode: "BDE1-1" },
  ] }),
  summary("AAA083", { barcode: "BDD7-3" }),
  summary("SOLD", { barcode: "BDE1-1" }),
  summary("UNKNOWN", {}),
  summary("PENDING", { barcode: "BDD7-3", receiptPending: true }),
  summary("EXCLUDED", { barcode: "BDD7-3", seoExclusion: { excluded: true } }),
  summary("INCOMPLETE", { barcode: "BDD7-3", readiness: { ready: false } }),
] });
const loadStock = async () => buildProductLaunchStockStatusIndex({
  rows: [{ eventId: "stock-1", barcode: "BDE1-1", desiredStatus: "SOLD_OUT",
    outcome: "SUCCEEDED", occurredAt: "2026-12-01T00:00:00.000Z" }],
});
const page = (query) => queryProductLaunchStockAwareSnapshotPage(index, query, loadStock);

test("list snapshots return both checked SEO models with their actual option sale states", async () => {
  const result = await page({ search: "aaa", stock: "SELLABLE", seoReadyOnly: true });
  assert.equal(result.total, 2);
  assert.deepEqual(result.items.map((item) => [item.id, item.stockAvailability.status, item.stockAvailability.selectable]),
    [["AAA083", "ON_SALE", true], ["AAA030", "PARTIAL_SOLD_OUT", true]]);
  assert.deepEqual(result.items[1].stockAvailability.options.map(({ barcode, status }) => [barcode, status]),
    [["BDE1-2", "ON_SALE"], ["BDE1-1", "SOLD_OUT"]]);
});

test("stock and SEO filters apply before page totals and preserve excluded and uncertain states", async () => {
  const second = await page({ stock: "ALL", seoReadyOnly: "true", pageSize: 1, page: 2 });
  assert.deepEqual([second.total, second.pageCount, second.items[0].id], [2, 2, "AAA030"]);
  const all = await page({ stock: "ALL" });
  for (const [id, status] of [["SOLD", "SOLD_OUT"], ["UNKNOWN", "UNKNOWN"], ["EXCLUDED", "EXCLUDED"]]) {
    const stock = all.items.find((item) => item.id === id).stockAvailability;
    assert.equal(stock.status, status);
    assert.equal(stock.selectable, false);
  }
});

test("a missing stock ledger never promotes a product into SEO selection", async () => {
  const offline = async () => { throw new Error("offline"); };
  for (const [query, total] of [[{}, 0], [{ stock: "ALL", seoReadyOnly: true }, 0], [{ stock: "UNKNOWN" }, 7]]) {
    const result = await queryProductLaunchStockAwareSnapshotPage(index, query, offline);
    assert.equal(result.total, total);
    assert.equal(result.stockAvailabilityMeta.ok, false);
    assert.ok(result.items.every((item) => item.stockAvailability.selectable === false));
  }
});
