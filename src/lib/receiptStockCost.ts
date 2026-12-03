import type { MonthlyCost } from "./monthlyPriceCore";
import type { ExactInventoryAfterReset } from "./inventoryStockControl";
import type { ProductMasterInventoryCostRow } from "./productMasterInventoryCostReadiness";

export type ReceiptStockBasis = {
  version: 1;
  receiptId: string;
  barcode: string;
  modelNo: string;
  receivedAt: string;
  receivedQuantity: number;
  openingQuantity: number;
  openingUnitCostKrw: number | null;
  previousReceiptId: string | null;
  draftId: string;
  cumulativeReceived: number;
  startBaseline: boolean;
};

type Opening = Pick<ReceiptStockBasis, "openingQuantity" | "openingUnitCostKrw" | "startBaseline">;
export function receiptStockOpening(
  previous: ReceiptStockBasis | undefined,
  exact: ExactInventoryAfterReset | undefined,
  master: ProductMasterInventoryCostRow | undefined,
): Opening {
  const tracked = !!previous;
  const reportExact = exact?.salesCoverageReady && exact.inventoryQuantityKnown !== false && !exact.manualStatusOnly;
  const masterExact = !exact && !tracked && master?.inventoryVerified && !master.inventoryRequiresReview && !master.initialZeroUnverified;
  const quantity = reportExact ? exact.exactInventoryQuantity : masterExact ? master!.inventoryQuantity : null;
  if (tracked && quantity === null) throw new Error("입고 전 정확재고의 판매 내역을 갱신한 뒤 다시 확인해 주세요.");
  if (quantity !== null && (!Number.isSafeInteger(quantity) || quantity < 0)) throw new Error("입고 전 재고 수량을 확인해 주세요.");
  const openingQuantity = quantity ?? 0;
  const cost = master?.hasConfirmedReceiptCost ? master.latestConfirmedReceiptCostKrw : null;
  if (!tracked && openingQuantity > 0 && (!Number.isSafeInteger(cost) || !cost || cost < 1)) {
    throw new Error("기존 정확재고의 확정 원가를 확인해 주세요.");
  }
  return { openingQuantity, openingUnitCostKrw: !tracked && openingQuantity > 0 ? cost : null, startBaseline: !tracked };
}

// Resolve each receipt against its own finalized landed cost. Replaying the chain also
// incorporates a later freight/FX close without changing any physical receipt amount.
export function valueReceiptStock(costs: MonthlyCost[], bases: ReceiptStockBasis[]): MonthlyCost[] {
  if (!bases.length) return costs;
  const byReceipt = new Map<string, MonthlyCost>();
  for (const cost of costs) for (const id of cost.receiptIds) {
    const key = id + ":" + cost.barcode;
    if (byReceipt.has(key)) throw new Error("입고 원가가 중복되었습니다.");
    byReceipt.set(key, cost);
  }
  const valued = new Map<string, { model: string; average: number; at: string }>();
  const latest = new Map<MonthlyCost, MonthlyCost>();
  const seen = new Set<string>();
  const quantityByCost = new Map<MonthlyCost, number>();
  for (const basis of [...bases].sort((a,b) => a.receivedAt.localeCompare(b.receivedAt))) {
    const key = basis.receiptId + ":" + basis.barcode;
    if (seen.has(key) || basis.version !== 1 || !Number.isSafeInteger(basis.openingQuantity) || basis.openingQuantity < 0 ||
      !Number.isSafeInteger(basis.receivedQuantity) || basis.receivedQuantity <= 0 || !Number.isFinite(Date.parse(basis.receivedAt))) throw new Error("입고 재고원가 증빙을 확인해 주세요.");
    seen.add(key);
    const cost = byReceipt.get(key);
    if (!cost) continue; // An unclosed receipt cannot supply a cost to its successor.
    const parent = basis.previousReceiptId ? valued.get(basis.previousReceiptId + ":" + basis.barcode) : null;
    if (parent && (parent.model !== basis.modelNo || parent.at >= basis.receivedAt)) throw new Error("이전 입고의 상품 또는 입고 순서가 다릅니다.");
    const openingCost = basis.previousReceiptId ? parent?.average : basis.openingUnitCostKrw;
    if (basis.openingQuantity && (!openingCost || !Number.isFinite(openingCost) || openingCost <= 0)) throw new Error("이전 입고의 확정 재고원가를 확인해 주세요.");
    const value = basis.openingQuantity * (openingCost ?? 0) + basis.receivedQuantity * cost.unitCostKrw;
    if (!Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) throw new Error("재고 평가금액 범위를 확인해 주세요.");
    const average = value / (basis.openingQuantity + basis.receivedQuantity);
    valued.set(key, { model: basis.modelNo, average, at: basis.receivedAt });
    quantityByCost.set(cost, (quantityByCost.get(cost) ?? 0) + basis.receivedQuantity);
    latest.set(cost, { ...cost, unitCostKrw: Math.round(average), stockValuedAt: basis.receivedAt });
  }
  for (const [cost, quantity] of quantityByCost) {
    // A draft may already have partial receipts from before this policy was enabled.
    if (quantity > cost.quantity || (cost.receiptIds.every(id => seen.has(id + ":" + cost.barcode)) && quantity !== cost.quantity)) throw new Error("입고 수량과 원가 증빙이 다릅니다.");
  }
  return costs.map(cost => latest.get(cost) ?? cost);
}

export function selectReceiptSellingCost(a: MonthlyCost, b: MonthlyCost) {
  if (a.stockValuedAt && b.stockValuedAt) return a.stockValuedAt >= b.stockValuedAt ? a : b;
  if (a.stockValuedAt) return a;
  if (b.stockValuedAt) return b;
  return a.unitCostKrw >= b.unitCostKrw ? a : b;
}
