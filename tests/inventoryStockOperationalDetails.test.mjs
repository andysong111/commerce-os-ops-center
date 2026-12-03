import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const bridgePath = new URL("../src/components/china-order-manager/InventoryStockOperationalDetails.tsx", import.meta.url);
const pagePath = new URL("../src/app/china-order-manager/stock-control/page.tsx", import.meta.url);

test("operational queue first open waits for a fresh inventory evidence read", async () => {
  const source = await readFile(bridgePath, "utf8");
  const queue = await readFile(new URL("../src/components/china-order-manager/StockSyncOperationalQueuePanel.tsx", import.meta.url), "utf8");
  assert.match(source, /await inventoryStockReadClient\.read<[^\n]+>\(INVENTORY_REFRESH_PATH, false\);[\s\S]+await inventoryStockReadClient\.read<QueuePayload>\(\s*INVENTORY_QUEUE_PATH,\s*false,?\s*\);[\s\S]+setInitialQueuePayload\(queuePayload\);[\s\S]+setHasFreshEvidence\(true\)/);
  assert.match(source, /if \(!detailsRef\.current\?\.open\) return;/);
  assert.match(source, /hasFreshEvidence \? \(\s*<StockSyncOperationalQueuePanel initialPayload=\{initialQueuePayload\} \/>/s);
  assert.match(queue, /loadQueue = useCallback\(async \(fresh = true\)/);
  assert.match(queue, /selectExactShoplingStockQueueJob\(\(await loadQueue\(\)\)\.jobs, target\)/);
});

test("stock control page uses the fresh-evidence operational details wrapper", async () => {
  const source = await readFile(pagePath, "utf8");
  assert.match(source, /InventoryStockOperationalDetails/);
  assert.match(source, /<InventoryStockOperationalDetails \/>/);
  assert.doesNotMatch(source, /<StockSyncOperationalQueuePanel\b/);
});
