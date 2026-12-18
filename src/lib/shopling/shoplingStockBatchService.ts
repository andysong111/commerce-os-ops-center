import { loadIndexedShoplingGoodsKeys } from "./shoplingBcodeIndex";
import { readShoplingStockVariants } from "./shoplingOptionStatus";
import { ShoplingReadClient, shoplingReadConfigFromEnv } from "./shoplingReadClient";
import { readReceiptMarkets } from "../receiptUniverseMarkets";
import { buildStockBatchPlan, packBarcode, packGoodsKeys, signStockItemPlan, stockTargetRows, validateStockProductStep, verifyStockItemPlan, type StockBatchItem, type StockItemPlan } from "./shoplingStockBatchPlan";

function normalizedItem(value: unknown): StockBatchItem {
  if (!value || typeof value !== "object") throw new Error("SHOPLING_STOCK_BATCH_ITEM_INVALID");
  const row = value as Record<string, unknown>;
  const barcode = String(row.barcode ?? "").normalize("NFKC").toUpperCase().replace(/[‐‑‒–—−]/g, "-").replace(/\s+/g, "");
  const desiredStatus = String(row.desiredStatus ?? "").trim().toUpperCase();
  const productKind = String(row.productKind ?? "").trim().toUpperCase();
  if (!/^B[A-Z]{2}\d+-\d+$/.test(barcode) || (desiredStatus !== "SOLD_OUT" && desiredStatus !== "ON_SALE") || (productKind !== "OPTION" && productKind !== "SINGLE")) {
    throw new Error("SHOPLING_STOCK_BATCH_ITEM_INVALID");
  }
  const rawKeys = row.goodsKeys ?? [];
  if (!Array.isArray(rawKeys) || rawKeys.some((key) => !/^\d{1,12}$/.test(String(key).trim()))) throw new Error("SHOPLING_STOCK_BATCH_KEYS_INVALID");
  const goodsKeys = [...new Set(rawKeys.map((key) => String(key).trim()))];
  return {barcode, desiredStatus, productKind, goodsKeys};
}

function planSecret() {
  const {authKey, loginId, companyId} = shoplingReadConfigFromEnv(process.env);
  return JSON.stringify([companyId, loginId, authKey]);
}

async function indexedKeysFor(item: StockBatchItem) {
  const indexed = await loadIndexedShoplingGoodsKeys(item.barcode);
  if (!indexed.length) throw new Error(`SHOPLING_BCODE_INDEX_MISSING:${item.barcode}`);
  if (item.barcode === packBarcode) {
    // Three historical index entries had no gather result. Check both sources
    // again at preflight and at execution. Never discard an explicit target.
    const historical = ["118400", "118401", "118402"];
    if (item.productKind !== "SINGLE" || packGoodsKeys.some(key => !indexed.includes(key))
      || indexed.some(key => !packGoodsKeys.includes(key) && !historical.includes(key))
      || item.goodsKeys.some(key => !packGoodsKeys.includes(key))) {
      throw new Error(`SHOPLING_STOCK_BATCH_INDEX_CHANGED:${item.barcode}`);
    }
    const config = shoplingReadConfigFromEnv(process.env);
    const found = await new ShoplingReadClient(config).readProductsByIds(historical, {verifyProductList:true});
    if (found.length || (await readReceiptMarkets(config, historical)).length) {
      throw new Error(`SHOPLING_STOCK_BATCH_INDEX_CHANGED:${item.barcode}`);
    }
    return indexed.filter(key => packGoodsKeys.includes(key));
  }
  return indexed;
}

// The index is cumulative. A missing option row alone cannot distinguish a
// retired listing from a partial response or a product with malformed options.
// Use the identical checks when signing and immediately before execution.
async function readStockScope(items: StockBatchItem[]) {
  const candidates = new Map<string, string[]>();
  const index = new Map<string, string[]>();
  const absent = new Map<string, string[]>();
  for (let offset = 0; offset < items.length; offset += 8) {
    await Promise.all(items.slice(offset, offset + 8).map(async (item) => {
      const indexed = await indexedKeysFor(item);
      index.set(item.barcode, indexed);
      candidates.set(item.barcode, [...new Set([...indexed, ...item.goodsKeys])].sort());
    }));
  }
  const keys = [...new Set([...candidates.values()].flat())].sort();
  const rows = await readShoplingStockVariants(keys);
  const present = new Set(rows.map(row => row.goodsKey));
  const missing = keys.filter(key => !present.has(key));
  if (missing.length) {
    for (const item of items) {
      const selected = candidates.get(item.barcode)!;
      const gaps = selected.filter(key => !present.has(key));
      if (!gaps.length) continue;
      // Preserve explicit targets and the exact retirement manifest for AAA193.
      const required = gaps.find(key => item.goodsKeys.includes(key));
      if (required || item.barcode === packBarcode || !rows.some(row =>
        selected.includes(row.goodsKey) && row.partnerOptionCode === item.barcode &&
        (row.productSaleStatus === "B" || row.productSaleStatus === "C"))) {
        throw new Error(`SHOPLING_STOCK_BATCH_PRODUCT_MISSING:${required ?? gaps[0]}`);
      }
      absent.set(item.barcode, gaps);
    }
    const config = shoplingReadConfigFromEnv(process.env);
    const client = new ShoplingReadClient(config);
    const products = await client.readProductsByIds(missing, {verifyProductList:true});
    if (products.length) throw new Error(`SHOPLING_STOCK_BATCH_PRODUCT_MISSING:${products[0].goods_key}`);
    // Each key fans out to all registered malls. Require every pair to reply.
    for (let offset = 0; offset < missing.length; offset += 3) {
      const links = await readReceiptMarkets(config, missing.slice(offset, offset + 3));
      if (links.length) throw new Error(`SHOPLING_STOCK_BATCH_PRODUCT_MISSING:${links[0].key}`);
    }
    for (const barcode of absent.keys()) {
      candidates.set(barcode, candidates.get(barcode)!.filter(key => present.has(key)));
      index.set(barcode, index.get(barcode)!.filter(key => present.has(key)));
    }
  }
  return {candidates, rows, absent, index};
}

export async function prepareShoplingStockBatch(values: unknown) {
  if (!Array.isArray(values) || !values.length || values.length > 50) throw new Error("SHOPLING_STOCK_BATCH_SIZE_INVALID");
  const items = values.map(normalizedItem);
  if (new Set(items.map((i) => i.barcode)).size !== items.length) throw new Error("SHOPLING_STOCK_BATCH_DUPLICATE_BARCODE");
  const {candidates, rows, absent} = await readStockScope(items);
  const { plans, products } = buildStockBatchPlan(items, candidates, rows);
  for (const plan of plans) {
    const gaps = absent.get(plan.barcode);
    if (gaps) plan.absentIndexKeys = gaps;
  }
  const secret = planSecret();
  return {
    planVersion: 2 as const, products,
    items: plans.map((p) => ({barcode: p.barcode, desiredStatus: p.desiredStatus, productKind: p.productKind,
      dependencies: p.dependencies, absentIndexKeys: p.absentIndexKeys, stockBatchPlan: signStockItemPlan(p, secret)})),
  };
}

export async function resolveShoplingStockItem(input: unknown, token: unknown, upgradedClient: boolean) {
  const item = normalizedItem(input);
  const {candidates, rows, absent, index} = await readStockScope([item]);
  const candidateKeys = candidates.get(item.barcode)!;
  const indexedGoodsKeys = index.get(item.barcode)!;
  let plan: StockItemPlan;
  if (token !== undefined && token !== null) {
    plan = verifyStockItemPlan(token, planSecret());
    if (plan.barcode !== item.barcode || plan.desiredStatus !== item.desiredStatus || plan.productKind !== item.productKind
      || JSON.stringify(plan.candidateKeys) !== JSON.stringify(candidateKeys)
      || JSON.stringify(plan.absentIndexKeys ?? []) !== JSON.stringify(absent.get(item.barcode) ?? [])) {
      throw new Error(`SHOPLING_STOCK_BATCH_PLAN_STALE:${item.barcode}`);
    }
  } else {
    plan = buildStockBatchPlan([item], candidates, rows).plans[0];
  }
  if (!upgradedClient && plan.steps.some((step) => step.optionCount > 1 && step.parentDesiredStatus)) {
    throw new Error("SHOPLING_STOCK_PARENT_EXTENSION_REQUIRED");
  }
  for (const key of candidateKeys) {
    const siblings = rows.filter((r) => r.goodsKey === key);
    if (!siblings.length) throw new Error(`SHOPLING_STOCK_BATCH_PRODUCT_MISSING:${key}`);
    const matches = stockTargetRows(item, siblings).filter((r) => r.partnerOptionCode === item.barcode);
    const step = plan.steps.find((s) => s.goodsKey === key);
    if (step ? matches.length !== 1 : matches.length > 0) throw new Error(`SHOPLING_STOCK_BATCH_PLAN_STALE:${key}`);
    if (step) {
      validateStockProductStep(step, siblings, "BEFORE");
    }
  }
  return {plan, indexedGoodsKeys};
}
