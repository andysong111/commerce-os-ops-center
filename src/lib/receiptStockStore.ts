import { createSupabaseAdminClient } from "./supabase/admin";
import { loadProductMasterInventoryCostReadiness } from "./productMasterInventoryCostReadiness";
import { readSalesBeforeReceipt } from "./inventoryStockSalesTailCoverage";
import { loadPurchaseCycleStockReport } from "./purchaseCycleStockReport";
import { receiptStockOpening, type ReceiptStockBasis } from "./receiptStockCost";
import type { ProductMasterInventoryCostRow } from "./productMasterInventoryCostReadiness";

const operation = "RECEIPT_STOCK_COST_BASIS";
type Operation = Record<string, unknown>;
type Row = { result_snapshot: ReceiptStockBasis };

export async function loadReceiptStockHeads(barcodes?: string[]): Promise<Map<string, ReceiptStockBasis>> {
  if (barcodes && barcodes.length > 80) {
    const chunks = new Map<string, ReceiptStockBasis>();
    for (let index = 0; index < barcodes.length; index += 80) {
      for (const [code, basis] of await loadReceiptStockHeads(barcodes.slice(index, index + 80))) chunks.set(code, basis);
    }
    return chunks;
  }
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("입고 재고원가 원장을 연결할 수 없습니다.");
  const latest = new Map<string, ReceiptStockBasis>();
  if (barcodes?.length === 0) return latest;
  for (let offset = 0; ; offset += 300) {
    let query = db.from("commerce_operation_runs").select("result_snapshot")
      .eq("operation_type", operation).eq("status", "SUCCEEDED");
    if (barcodes) query = query.in("result_snapshot->>barcode", barcodes);
    const result = await query.order("source_event_id").range(offset, offset + 299);
    if (result.error || !Array.isArray(result.data)) throw new Error("입고 재고원가 원장을 읽을 수 없습니다.");
    for (const { result_snapshot: basis } of result.data as Row[]) {
      if (!basis?.barcode || basis.version !== 1 || !basis.receiptId) throw new Error("입고 기준점 증빙을 확인해 주세요.");
      if (!Number.isFinite(Date.parse(basis.receivedAt))) throw new Error("이전 입고 시각을 확인해 주세요.");
      const prior = latest.get(basis.barcode);
      if (!prior || basis.receivedAt > prior.receivedAt) latest.set(basis.barcode, basis);
    }
    if (result.data.length < 300) return latest;
  }
}

// Reconciliation keys may already exist after an earlier partial delivery. All new
// receipt, valuation and opening rows must use a strict all-or-nothing insert.
export async function pendingReceiptReconciliations(rows: Operation[]) {
  if (!rows.length) return rows;
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("입고 대조 원장 연결이 필요합니다.");
  const {data,error} = await db.from("commerce_operation_runs").select("source_event_id")
    .in("source_event_id", rows.map(row => String(row.source_event_id)));
  if (error || !Array.isArray(data)) throw new Error("이전 입고 대조 기록을 확인해 주세요.");
  const saved = new Set(data.map(row => row.source_event_id));
  return rows.filter(row => !saved.has(row.source_event_id));
}

export async function prepareReceiptStock(operations: Operation[]) {
  const receipts = operations.filter(op => (op.result_snapshot as Operation).receiptCost);
  if (!receipts.length) return [];
  const codes = receipts.map(op => String((op.result_snapshot as Operation).barcode));
  const heads = await loadReceiptStockHeads(codes);
  const [report, master] = await Promise.all([loadPurchaseCycleStockReport({ refreshSales: true }), loadProductMasterInventoryCostReadiness()]);
  if (report.blockers.some(reason => !reason.startsWith("PURCHASE_STOCK_EVIDENCE_REQUIRED:"))) {
    throw new Error("입고 전 재고 원장을 읽지 못했습니다. 다시 확인해 주세요.");
  }
  if (!master.contentFingerprint || !Number.isFinite(Date.parse(master.generatedAt)) ||
      Math.abs(Date.now() - Date.parse(master.generatedAt)) > 15 * 60_000) throw new Error("입고 전 상품마스터 기준 시각을 확인해 주세요.");
  const capturedAt = new Date().toISOString();
  const additional: Operation[] = [];
  const prepared = receipts.map(op => {
    const result = op.result_snapshot as Operation;
    const cost = result.receiptCost as { barcode: string; modelNumber: string; optionName: string; receiptId: string; receivedAt: string; quantity: number };
    const barcode = cost.barcode;
    const head = heads.get(barcode);
    if (head && (head.receivedAt >= capturedAt || head.receiptId === cost.receiptId)) throw new Error("입고 순서가 변경됐습니다. 다시 확인해 주세요.");
    if (head?.draftId === result.draftId && head && head.cumulativeReceived !== Number(result.cumulativeReceived) - cost.quantity) throw new Error("입고 잔량이 변경됐습니다. 다시 확인해 주세요.");
    const previous = head?.modelNo === cost.modelNumber ? head : undefined;
    const rows = master.rows.filter(row => row.barcode === barcode);
    const exactRows = report.rows.filter(row => row.barcode === barcode);
    if (rows.length > 1 || exactRows.length > 1) throw new Error("중복된 입고 상품 기준점을 확인해 주세요.");
    const exact = exactRows[0];
    const location = result.receiptLocation as { skuId?: string } | undefined;
    const reassigned = (!!head && !previous) || !!(exact?.modelNo && exact.modelNo !== cost.modelNumber) ||
      !!(location?.skuId && rows[0] && rows[0].skuId !== location.skuId);
    if (previous && reassigned) throw new Error("기존 입고와 상품 식별자가 다릅니다.");
    const opening = receiptStockOpening(previous, reassigned ? undefined : exact, reassigned ? undefined : rows[0]);
    const since = exact ? exact.salesObservedBefore : master.generatedAt;
    if (opening.openingQuantity && (!since || !Number.isFinite(Date.parse(since)) ||
        Date.parse(capturedAt) - Date.parse(since) > 15 * 60_000 || Date.parse(since) > Date.parse(capturedAt) + 1 ||
        (previous && since < previous.receivedAt))) throw new Error("입고 직전까지의 판매 범위를 갱신해 주세요.");
    return { op, result, cost, barcode, head, previous, opening, since, exact: reassigned ? undefined : exact };
  });
  const sold = await readSalesBeforeReceipt(prepared.flatMap(({ barcode, opening, since }) =>
    opening.openingQuantity && since && since < capturedAt ? [{ barcode, resetAt: since }] : []), capturedAt);
  for (const { op, result, cost, barcode, head, previous, opening, since, exact } of prepared) {
    const soldBeforeReceipt = sold.get(barcode) ?? 0;
    opening.openingQuantity = Math.max(0, opening.openingQuantity - soldBeforeReceipt);
    if (!opening.openingQuantity) opening.openingUnitCostKrw = null;
    // Read the ledger up to the same timestamp as the incoming units.
    cost.receivedAt = capturedAt;
    (op.input_snapshot as Operation).occurredAt = capturedAt;
    op.started_at = op.finished_at = op.updated_at = capturedAt;
    const basis: ReceiptStockBasis = { version: 1, draftId: String(result.draftId), cumulativeReceived: Number(result.cumulativeReceived), barcode, modelNo: cost.modelNumber, receiptId: cost.receiptId,
      receivedAt: cost.receivedAt, receivedQuantity: cost.quantity, previousReceiptId: previous?.receiptId ?? null, ...opening };
    result.stockBasis = basis;
    const common = { ...("error_message" in op ? {error_message: op.error_message} : {}), status: "SUCCEEDED", source: "ops-center-receipt-stock", actor_type: op.actor_type,
      started_at: cost.receivedAt, finished_at: cost.receivedAt, updated_at: cost.receivedAt, correlation_id: "inventory-stock:" + barcode };
    // Claim the predecessor, not the new UUID. The batch INSERT rolls back two receipts racing for the same stock.
    additional.push({ ...common, operation_type: operation, source_event_id: "receipt-cost-after:" + barcode + ":" + (head?.receiptId ?? "opening"),
      input_snapshot: { receiptId: cost.receiptId, salesObservedBefore: since, soldBeforeReceipt }, result_snapshot: basis });
    if (opening.startBaseline) {
      const baselineQuantity = opening.openingQuantity + cost.quantity;
      if (!Number.isSafeInteger(baselineQuantity) || baselineQuantity <= 0 || baselineQuantity > 1_000_000 || !op.source_event_id) {
        throw new Error("입고 기준 수량과 원본 전표를 확인해 주세요.");
      }
      const eventId = "receipt-stock:" + cost.receiptId + ":" + barcode;
      const baseline = { barcode, eventId, occurredAt: cost.receivedAt, observationSource: "RECEIPT",
        modelNo: cost.modelNumber, productKind: exact?.productKind ?? (!cost.optionName || cost.optionName === "단품" ? "SINGLE" : "OPTION"),
        baselineQuantity, receiptId: cost.receiptId, receiptEventKey: op.source_event_id, note: "실입고 수량 기준점" };
      additional.push({ ...common, operation_type: "INVENTORY_STOCKTAKE_BASELINE_EVENT", source_event_id: eventId,
        input_snapshot: baseline, result_snapshot: { snapshot: baseline } });
    }
  }
  return additional;
}

export async function managedReceiptStockForPlanning() {
  const heads = await loadReceiptStockHeads();
  const report = heads.size ? await loadPurchaseCycleStockReport() : null;
  const exact = new Map(report?.rows.map(row => [row.barcode, row]));
  return (row: ProductMasterInventoryCostRow): ProductMasterInventoryCostRow | undefined => {
    const head = heads.get(row.barcode);
    if (!head) return undefined;
    const stock = exact.get(row.barcode);
    const ready = stock?.salesCoverageReady === true && stock.inventoryQuantityKnown !== false && !stock.manualStatusOnly &&
      (!stock.modelNo || stock.modelNo === head.modelNo) && Number.isSafeInteger(stock.exactInventoryQuantity) && stock.exactInventoryQuantity >= 0;
    return { ...row, inventoryQuantity: ready ? stock!.exactInventoryQuantity : 0, inventoryVerified: ready,
      inventoryVerification: ready ? "VERIFIED" : "REVIEW", inventoryRequiresReview: !ready,
      inventoryBaselineKind: "RECEIPT_STOCK", initialZeroUnverified: false };
  };
}
