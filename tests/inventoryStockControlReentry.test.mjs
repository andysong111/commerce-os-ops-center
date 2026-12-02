import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

async function loadInventoryPureHelpers() {
  const sourcePath = new URL("../src/lib/inventoryStockControl.ts", import.meta.url);
  let source = await readFile(sourcePath, "utf8");
  source = source.replace(/^import .*?;\s*$/gms, (match) => {
    // Remove only the top import block; the pure helpers under test have no runtime dependency on it.
    return match.includes("function object") ? match : "";
  });
  source = source.replace(/^(import[\s\S]*?)(?=export const INVENTORY_STOCKOUT_RESET_OPERATION_TYPE)/, "");
  source += "\nexport { receiptPointsFromRows, stateTransition };\n";
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const directory = await mkdtemp(
    join(dirname(fileURLToPath(sourcePath)), ".inventory-reentry-test-"),
  );
  const file = join(directory, "inventoryStockControl.mjs");
  await writeFile(file, output);
  try {
    return await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const { receiptPointsFromRows, stateTransition } = await loadInventoryPureHelpers();

const resetAt = "2026-09-01T00:00:00.000Z";

function point(occurredAt, delta, order = delta >= 0 ? 0 : 1, type = delta >= 0 ? "RECEIPT" : "SALE") {
  return { occurredAt, delta, order, type };
}

test("confirmed receipt after stockout reset restores desired Shopling state to ON_SALE", () => {
  const transition = stateTransition(resetAt, [point("2026-09-02T00:00:00.000Z", 5)]);
  assert.equal(transition.quantityOnHand, 5);
  assert.equal(transition.desired, "ON_SALE");
  assert.equal(transition.desiredSince, "2026-09-02T00:00:00.000Z");
});

test("sales after restock keep ON_SALE while exact inventory remains positive", () => {
  const transition = stateTransition(resetAt, [
    point("2026-09-02T00:00:00.000Z", 10),
    point("2026-09-03T00:00:00.000Z", -4),
  ]);
  assert.equal(transition.quantityOnHand, 6);
  assert.equal(transition.desired, "ON_SALE");
  assert.equal(transition.desiredSince, "2026-09-02T00:00:00.000Z");
});

test("inventory returning to zero switches to SOLD_OUT and a later receipt switches back to ON_SALE", () => {
  const transition = stateTransition(resetAt, [
    point("2026-09-02T00:00:00.000Z", 5),
    point("2026-09-03T00:00:00.000Z", -5),
    point("2026-09-04T00:00:00.000Z", 3),
  ]);
  assert.equal(transition.quantityOnHand, 3);
  assert.equal(transition.desired, "ON_SALE");
  assert.equal(transition.desiredSince, "2026-09-04T00:00:00.000Z");
});

test("cumulative China receipt events produce only incremental stock deltas", () => {
  const rows = [
    {
      started_at: "2026-09-02T00:00:00.000Z",
      input_snapshot: {
        sourceSystem: "china-order-manager", sourceLineId: "draft-1:line-1", barcode: "BZZ341-1",
        status: "PARTIALLY_RECEIVED", requestedQuantity: 10, orderedQuantity: 10, receivedQuantity: 4,
        occurredAt: "2026-09-02T00:00:00.000Z",
      },
    },
    {
      started_at: "2026-09-03T00:00:00.000Z",
      input_snapshot: {
        sourceSystem: "china-order-manager", sourceLineId: "draft-1:line-1", barcode: "BZZ341-1",
        status: "RECEIVED", requestedQuantity: 10, orderedQuantity: 10, receivedQuantity: 10,
        occurredAt: "2026-09-03T00:00:00.000Z",
      },
    },
  ];
  const points = receiptPointsFromRows(rows);
  assert.deepEqual(points.map((row) => row.delta), [4, 6]);
  assert.equal(points.reduce((sum, row) => sum + row.delta, 0), 10);
});

test("a confirmed physical receipt preserves overdelivery in stock and a replay adds no units", () => {
  const input_snapshot = { sourceSystem: "purchase", sourceLineId: "cycle:option", barcode: "BCE6-3",
    status:"RECEIVED",orderedQuantity:10,receivedQuantity:15, occurredAt:"2026-11-30T04:00:00Z" };
  const row = { input_snapshot, result_snapshot:{pricingVoucherHash:"a".repeat(64),receivedNow:15} };
  assert.deepEqual(receiptPointsFromRows([row,row]).map(p=>p.delta),[15]);
  assert.deepEqual(receiptPointsFromRows([{input_snapshot}]).map(p=>p.delta),[10]);
});

test("Shopling ON_SALE API maps to status B and preserves the existing option quantity", async () => {
  const source = await readFile("src/lib/shopling/shoplingOptionStatus.ts", "utf8");
  assert.match(source, /return desired === "SOLD_OUT" \? "C" : "B"/);
  assert.match(source, /<optStatus>\$\{target\}<\/optStatus>/);
  // Status sync never sends quantity. It independently reads it back and fails
  // closed if Shopling changed it as an unintended side effect.
  const modifyBuilder = source.slice(
    source.indexOf("function buildModifyXml"),
    source.indexOf("function parseModifyResponse"),
  );
  assert.doesNotMatch(modifyBuilder, /optQty/);
  assert.match(source, /last\.optionQuantity === expectedQuantity/);
  assert.match(source, /SHOPLING_OPTION_READBACK_QTY_MISMATCH/);
});

test("option stock-sync extension accepts ON_SALE and forwards desiredStatus through the API bridge", async () => {
  const background = await readFile("public/shopling-stock-state-sync/background-v052.js", "utf8");
  assert.match(background, /\["SOLD_OUT", "ON_SALE"\]\.includes\(desiredStatus\)/);
  assert.match(background, /job:\s*\{[\s\S]*\.\.\.active\.job,[\s\S]*goodsKeys:/);
  assert.match(background, /API 상태변경 → A21 전건 직렬송신/);
});

test("SINGLE route keeps A4 as the first mutation and A21 as the sale-status transmission stage", async () => {
  const background = await readFile("public/shopling-stock-state-sync/background-v052.js", "utf8");
  assert.match(background, /productKind === "OPTION" \? \["A6", "A21_LIST"\] : \["A4", "A21_LIST"\]/);
  assert.match(background, /stage: "A4"/);
  assert.match(background, /A4 → A21 상품판매상태 송신/);
});

test("HF11 SINGLE A21 list delegates row selection to the literal price-extension engine without altering HF10 OPTION core", async () => {
  const background = await readFile("public/shopling-stock-state-sync/background-v056.js", "utf8");
  assert.match(background, /importScripts\("background-v055\.js"\)/);
  assert.match(background, /PRICE_EXTENSION_CONTENT_A21_LITERAL_SINGLE_LIST_ONLY/);
  assert.match(background, /active\.job\?\.productKind === "SINGLE"/);
  assert.match(background, /goodsKeys: \[goodsKey\]/);
  assert.match(background, /type: CANONICAL_ASSIGN/);
});

test("HF11 SINGLE popup sends only product sale status and maps both SOLD_OUT and ON_SALE explicitly", async () => {
  const popup = await readFile("public/shopling-stock-state-sync/content-stock-single-popup-v011.js", "utf8");
  assert.match(popup, /상품판매상태송신/);
  assert.match(popup, /desiredStatus === "SOLD_OUT" \? "품절" : desiredStatus === "ON_SALE" \? "판매중"/);
  assert.match(popup, /\^상품수정\\s\*송신\$/);
  assert.match(popup, /clickViaMain\(button\)/);
  assert.doesNotMatch(popup, /옵션송신만/);
});

test("HF11 SINGLE result waits for a stable product-complete footer and closes only its managed result window/tab", async () => {
  const background = await readFile("public/shopling-stock-state-sync/background-v056.js", "utf8");
  assert.match(background, /STABLE_MS = 2_500/);
  assert.match(background, /productComplete: \/상품\\s\*수정\\s\*전송이\\s\*완료되었습니다/);
  assert.match(background, /closeManagedSinglePopup/);
  assert.match(background, /chrome\.windows\.remove\(windowId\)/);
  assert.match(background, /chrome\.tabs\.remove\(tabId\)/);
});

test("OPTION A6 replaces stale cached goodsKeys with the complete deduplicated live discovery set", async () => {
  const background = await readFile("public/shopling-stock-state-sync/background-v052.js", "utf8");
  assert.match(background, /const discoveredGoodsKeys = Array\.isArray\(result\?\.evidence\?\.discoveredGoodsKeys\)/);
  assert.match(background, /\[\.\.\.new Set\(result\.evidence\.discoveredGoodsKeys/);
  assert.match(background, /active\.job\.goodsKeys = discoveredGoodsKeys/);
  assert.match(background, /active\.job\.discoveredGoodsKeys = discoveredGoodsKeys/);
  assert.match(background, /active\.goodsKeyIndex = 0/);
});

test("OPTION API bridge applies every discovered goodsKey serially and stops safely on a partial failure", async () => {
  const bridge = await readFile("public/shopling-stock-state-sync/content-ops-v021.js", "utf8");
  assert.match(bridge, /for \(let index = 0; index < goodsKeys\.length; index \+= 1\)/);
  assert.match(bridge, /const goodsKey = goodsKeys\[index\]/);
  assert.match(bridge, /const result = await applyOptionStatusApi\(job, goodsKey\)/);
  assert.match(bridge, /SHOPLING_OPTION_API_PARTIAL_FAILED_RETRY_SAFE/);
  assert.match(bridge, /failedGoodsKey: goodsKey/);
});

test("multi-goodsKey OPTION transmission advances exactly one goodsKey after each confirmed result and does not rerun A6", async () => {
  const base = await readFile("public/shopling-stock-state-sync/background-v020.js", "utf8");
  assert.match(base, /const nextIndex = Number\(active\.goodsKeyIndex \|\| 0\) \+ 1/);
  assert.match(base, /if \(nextIndex >= active\.job\.goodsKeys\.length\)/);
  assert.match(base, /active\.goodsKeyIndex = nextIndex/);
  assert.match(base, /active\.stage = active\.job\.productKind === "OPTION" \? "A21_LIST" : "A4"/);
  assert.match(base, /다음 goods key \$\{currentGoodsKey\(active\)\} 고정 A21 탭 옵션송신 계속/);
});

test("HF10 closes only the completed option popup after serial advance while protecting fixed A6/A21 worker windows", async () => {
  const hf10 = await readFile("public/shopling-stock-state-sync/background-v055.js", "utf8");
  assert.match(hf10, /const advanced = await continueNextGoodsKey\(latest, sender, evidence\)/);
  assert.match(hf10, /const closeResult = await closeManagedPopupV055\(tabId, latest\)/);
  assert.match(hf10, /if \(stage === "A21_POPUP" \|\| !Number\.isInteger\(value\?\.tabId\)\) continue/);
  assert.match(hf10, /protectedWindowIds\.has\(tab\.windowId\)/);
});

test("HF12 wraps HF11 and recognizes an already-loaded A4 product-list frame instead of re-clicking the menu", async () => {
  const route = await readFile("src/app/api/shopling-stock-state-sync/download-hf12/route.ts", "utf8");
  assert.match(route, /getHf11Download/);
  assert.match(route, /HF12_SINGLE_A4_EXACT_FRAME_REUSE_NO_REENTRY_LOOP/);
  assert.match(route, /path === "\/prod\/prodlst\.phtml" && hasExact\("샵플링상품코드"\)/);
  assert.match(route, /singleA4RepeatedMenuClickAfterExactLoad: false/);
});

test("HF12 patches the packaged A4 worker to trust the exact prodLst path while preserving the locked OPTION and SINGLE A21 checkpoints", async () => {
  const route = await readFile("src/app/api/shopling-stock-state-sync/download-hf12/route.ts", "utf8");
  assert.match(route, /String\(location\.pathname \|\| ""\)\.toLowerCase\(\) === "\/prod\/prodlst\.phtml"/);
  assert.match(route, /manifest\.background\.service_worker !== "background-v056\.js"/);
  assert.match(route, /background-v055\.js/);
  assert.match(route, /background-v056\.js/);
  assert.match(route, /content-a21-canonical-v014\.js/);
  assert.match(route, /optionA21Execution: "HF10_PRICE_EXTENSION_LITERAL_UNCHANGED"/);
  assert.match(route, /hf11SingleA21CheckpointPreserved: true/);
});


test("confirmed physical stockout returns direct SOLD_OUT Shopling jobs without a status pre-read", async () => {
  const route = await readFile("src/app/api/inventory-stock-control/batch/route.ts", "utf8");
  assert.match(route, /desiredStatus: "SOLD_OUT" as const/);
  assert.match(route, /directOperatorCommand: true as const/);
  assert.match(route, /goodsKeys: \[\] as string\[\]/);
  assert.match(route, /Shopling 품절 전송 작업을 즉시 준비했습니다/);
});

test("unified operator sends returned direct jobs immediately and never reloads the page to wait for queue discovery", async () => {
  const panel = await readFile("src/components/china-order-manager/InventoryStockoutOperatorPanel.tsx", "utf8");
  assert.match(panel, /COMMERCE_OS_SHOPLING_STOCK_SYNC_PARALLEL_START/);
  assert.match(panel, /COMMERCE_OS_SHOPLING_STOCK_SYNC_START/);
  assert.match(panel, /inventory-stock-control\/unified-batch/);
  assert.match(panel, /stockoutBarcodes/);
  assert.match(panel, /onSaleBarcodes/);
  assert.match(panel, /stocktakeItems/);
  assert.match(panel, /directQueue\.current = \[/);
  assert.match(panel, /const supported = supportsAllDateStockSync\(version\)/);
  assert.match(panel, /extensionReadyRef\.current = supported/);
  assert.match(panel, /supportsMallPriceDropdown\(version\)/);
  assert.match(panel, /v0\.6\.64 이상으로 업데이트해 주세요/);
  assert.match(panel, /!extensionReadyRef\.current/);
  assert.doesNotMatch(panel, /window\.location\.reload/);
});

test("stock sync event writes acknowledge immediately instead of refreshing Canonical Tail on every STARTED or result record", async () => {
  const route = await readFile("src/app/api/inventory-stock-control/sync/route.ts", "utf8");
  const post = route.slice(route.indexOf("export async function POST"));
  assert.match(post, /storeInventoryOperation/);
  assert.match(post, /Shopling 재고상태 동기화 결과를 저장했습니다/);
  assert.doesNotMatch(post, /refreshTail:\s*true/);
  assert.doesNotMatch(post, /tailSalesRefresh/);
});

test("direct unified result messaging ends Commerce OS responsibility at Shopling dispatch acceptance", async () => {
  const panel = await readFile("src/components/china-order-manager/InventoryStockoutOperatorPanel.tsx", "utf8");
  assert.match(panel, /marketFailuresAdvisory/);
  assert.match(panel, /전송 접수 완료 · 마켓별 최종 결과는 Shopling에서 계속 처리됩니다/);
});


test("currently running operational lanes are not mislabeled as STARTED/UNCERTAIN exceptions", async () => {
  const panel = await readFile(
    "src/components/china-order-manager/StockSyncOperationalQueuePanel.tsx",
    "utf8",
  );
  assert.match(panel, /!runningBarcodes\.includes\(row\.barcode\)/);
  assert.match(panel, /!directCommandBarcodes\.has\(row\.barcode\)/);
  assert.match(panel, /\[jobs, report, runningBarcodes\]/);
});


test("manual on-sale authority keeps quantity unknown and yields to a newer physical inventory fact", async () => {
  const source = await readFile("src/lib/inventoryManualOnSale.ts", "utf8");
  assert.match(source, /INVENTORY_MANUAL_ON_SALE_EVENT/);
  assert.match(source, /manualStatusOnly: true/);
  assert.match(source, /inventoryQuantityKnown: false/);
  assert.match(source, /return manualAt > rowAt/);
  assert.match(source, /desiredStatus: "ON_SALE"/);
  assert.match(source, /판매중 전환은 Shopling 판매상태만 수동으로 유지/);
});

test("quantity-free on-sale batch returns direct ON_SALE jobs without creating a stocktake quantity", async () => {
  const route = await readFile(
    "src/app/api/inventory-stock-control/on-sale/batch/route.ts",
    "utf8",
  );
  assert.match(route, /desiredStatus: "ON_SALE" as const/);
  assert.match(route, /inventoryQuantityKnown: false/);
  assert.match(route, /manualStatusOnly: true/);
  assert.match(route, /재고수량은 변경하지 않습니다/);
  assert.doesNotMatch(route, /baselineQuantity/);
  assert.doesNotMatch(route, /INVENTORY_STOCKTAKE_BASELINE_OPERATION_TYPE/);
});

test("manual on-sale operator accepts B-codes only and sends Shopling ON_SALE directly", async () => {
  const panel = await readFile(
    "src/components/china-order-manager/InventoryManualOnSaleOperatorPanel.tsx",
    "utf8",
  );
  assert.match(panel, /inventory-stock-control\/on-sale\/batch/);
  assert.match(panel, /desiredStatus: "ON_SALE"/);
  assert.match(panel, /COMMERCE_OS_SHOPLING_STOCK_SYNC_START/);
  assert.match(panel, /재고수량은 입력·변경하지 않으며/);
  assert.doesNotMatch(panel, /baselineQuantity/);
});

test("inventory page exposes one unified stockout, on-sale, and stocktake control", async () => {
  const page = await readFile(
    "src/app/china-order-manager/stock-control/page.tsx",
    "utf8",
  );
  assert.match(page, /InventoryStockoutOperatorPanel/);
  assert.doesNotMatch(page, /InventoryManualOnSaleOperatorPanel/);
  assert.doesNotMatch(page, /InventoryStocktakeOperatorPanel/);
  assert.match(page, /chrome:\/\/extensions/);
});

test("inventory overview and operational queue label status-only ON_SALE as quantity unknown", async () => {
  const [overview, queue] = await Promise.all([
    readFile(
      "src/components/china-order-manager/InventoryStockOverviewPanel.tsx",
      "utf8",
    ),
    readFile(
      "src/components/china-order-manager/StockSyncOperationalQueuePanel.tsx",
      "utf8",
    ),
  ]);
  assert.match(overview, /판매중\(수동\)/);
  assert.match(overview, /"미확정"/);
  assert.match(queue, /job\.manualStatusOnly \? "판매중\(수동\)"/);
  assert.match(queue, /job\.inventoryQuantityKnown === false/);
});


test("manual on-sale rows pass through retry-lock normalization after the manual overlay", async () => {
  const [authoritative, overviewRoute] = await Promise.all([
    readFile("src/lib/inventoryStockAuthoritativeReport.ts", "utf8"),
    readFile("src/app/api/inventory-stock-control/route.ts", "utf8"),
  ]);
  assert.match(authoritative, /withManualOnSale[\s\S]*normalizeRetryableShoplingSyncReportWithEvidence\(withManualOnSale\)/);
  assert.match(overviewRoute, /normalizeRetryableShoplingSyncReportWithEvidence\([\s\S]*overlayInventoryStockControlReportWithManualOnSale\(report\)/);
});
