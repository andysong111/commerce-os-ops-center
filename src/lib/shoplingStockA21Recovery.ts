import { createHash } from "node:crypto";
import type { ShoplingStockRetransmissionItem } from "./inventoryShoplingRetransmissionPlan";
import type { StockPlanProduct } from "./shoplingStockBatchPreflight";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

type Item = ShoplingStockRetransmissionItem & { state: string };
type Current = { latestSyncOutcome: string | null; exactInventoryQuantity: number; modelNo: string | null };
const productSend = "PRODUCT_SALE_STATUS_SEND";

// Narrow, operator-only recovery. A failed search is not proof of a failed submit.
// Require the original API receipt and the entire still-unsent first group.
function unsubmittedKeys(item: Item, events: Record<string, unknown>[]) {
  const [start, failure] = events;
  if (events.length !== 2 || start.outcome !== "STARTED" || failure.outcome !== "FAILED"
    || events.some(e => e.jobId !== item.jobId || e.barcode !== item.barcode
      || e.desiredStatus !== "SOLD_OUT" || e.productKind !== "SINGLE")) return null;
  const evidence = record(failure.evidence);
  const history = evidence.history;
  const remaining = evidence.remainingTransmissionGroups;
  if (evidence.code !== "A21_GOODSKEY_RESULT_MISSING" || evidence.stage !== "A21_LIST"
    || evidence.canonicalStage !== "SEARCH_SUBMITTED" || evidence.attempt !== 1 || evidence.autoRetry !== false
    || evidence.stockPlanComplete !== false || evidence.stoppedGroup !== 0
    || !Array.isArray(evidence.completedStockPlanLegs) || evidence.completedStockPlanLegs.length !== 0
    || !Array.isArray(remaining) || remaining.length !== 1
    || !Array.isArray(history) || !history.some(e => e?.canonicalStage === "SEARCH_SUBMITTED")
    || [evidence, ...history].some(e => e?.stage !== "A21_LIST" || (e.canonicalStage && e.canonicalStage !== "SEARCH_SUBMITTED")
      || e.popupObserved || e.popupTabId || e.exactOwnerA21PopupTabId || e.acceptedPopupTabId || e.shoplingSubmitInvoked
      || e.submitConfirmSeen || e.shoplingDispatchAccepted || e.shoplingTransmissionStarted || e.responsibilityReceiptAccepted
      || e.originalSubmitReceipt || e.lastMileReceipt || e.receipt || e.stockStateGroupReceipts?.length || e.completedBatchKeys?.length)) return null;
  const group = remaining[0];
  const keys = group?.goodsKeys;
  const api = history[0]?.stockStateApiEvidence;
  const groups = history[0]?.transmissionGroups;
  if (group?.desiredStatus !== "SOLD_OUT" || group.effectiveProductKind !== "SINGLE" || group.transmissionKind !== productSend
    || !Array.isArray(keys) || keys.length < 2 || new Set(keys).size !== keys.length
    || !Array.isArray(groups) || groups.length !== 1 || groups[0]?.batchCount !== 1
    || groups[0]?.goodsKeyCount !== keys.length || groups[0]?.transmissionKind !== productSend
    || !Array.isArray(api) || api.length !== keys.length
    || keys.some((key, i) => typeof key !== "string" || !/^\d+$/.test(key) || group.optionCounts?.[key] !== 1
      || api[i]?.matchedGoodsKey !== key || api[i]?.barcode !== item.barcode || api[i]?.goodsOptionCount !== 1
      || api[i]?.desiredStatus !== "SOLD_OUT" || api[i]?.productReceipt?.statusAfter !== "C")) return null;
  return keys as string[];
}

export function a21RecoveryFor(latest: { requestId: string; items: Item[] } | null, current: Map<string, Current>,
  events: Record<string, unknown>[]) {
  if (!latest?.requestId.startsWith("unified-command:inventory-unified-batch:") || !latest.items.length
    || latest.items.length > 50 || new Set(latest.items.map(i => i.barcode)).size !== latest.items.length) return null;
  const targets = [];
  for (const item of latest.items) {
    const row = current.get(item.barcode);
    if (item.state !== "FAILED" || !item.directOperatorCommand || item.mode !== "REPLAY" || !item.stockBatchPlan
      || item.stockBatchDependencies?.length || item.productKind !== "SINGLE" || item.desiredStatus !== "SOLD_OUT"
      || row?.latestSyncOutcome !== "FAILED" || row.exactInventoryQuantity !== 0 || !item.modelNo || row.modelNo !== item.modelNo) return null;
    const related = events.filter(e => e.jobId === item.jobId || (e.barcode === item.barcode && String(e.occurredAt) >= item.desiredSince));
    const keys = unsubmittedKeys(item, related);
    if (!keys) return null;
    targets.push({ barcode: item.barcode, keys });
  }
  // Same source always gets one insert id, even in two tabs.
  const batchId = "a21-recovery-" + createHash("sha256").update(latest.requestId).digest("hex");
  return { batchId, sourceRequestId: latest.requestId, barcodes: targets.map(t => t.barcode), targets };
}

export function verifyA21RecoveryProducts(targets: { barcode: string; keys: string[] }[], products: StockPlanProduct[]) {
  const expected = new Map(targets.flatMap(t => t.keys.map(key => [key, t.barcode] as const)));
  if (expected.size !== targets.reduce((n, t) => n + t.keys.length, 0) || expected.size !== products.length
    || products.some(p => !expected.has(p.goodsKey) || p.finalizeBarcode !== expected.get(p.goodsKey)
      || p.productSaleStatus !== "C" || p.parentDesiredStatus !== "SOLD_OUT" || p.options.length !== 1
      || p.options[0].barcode !== p.finalizeBarcode || !expected.delete(p.goodsKey))) {
    throw new Error("기존 품절 상품번호 또는 샵플링 상태가 달라져 전송하지 않았습니다.");
  }
}
