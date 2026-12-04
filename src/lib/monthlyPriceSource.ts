import { selectReceiptSellingCost, valueReceiptStock, type ReceiptStockBasis } from "./receiptStockCost";
import { pricingVoucherCosts } from "@/lib/confirmedInboundPriceSource";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { InternalChinaPurchaseDraft } from "@/lib/internalChinaPurchaseDraft";
import { applyInternalChinaActualPurchaseCosts, applyInternalChinaQuantityOverrides, type InternalChinaQuantityOverride } from "@/lib/internalChinaDraftQuantityOverride";
import { buildInternalChinaMonthlyPurchaseSummaryFromRows } from "@/lib/internalChinaMonthlyPurchaseSummary";
import { buildInternalChinaForwarderCostSummaryFromDraft, loadActualPurchaseCostDraft } from "@/lib/internalChinaForwarderCost";
import { loadProductPlanningSnapshot } from "@/lib/productDecisionLiveRefresh";
import { loadShoplingProductGroupsByGoodsKey } from "@/lib/shopling/shoplingProductGroupRegistry";
import { monthlyCostsFromEvidence, monthlyHash, monthlyRecord, monthlyMonth, purchaseRunDraftId, monthlyProtectedCosts, MONTHLY_PRICE_POLICY, type MonthlyCost, type MonthlyPriceCandidate } from "@/lib/monthlyPriceCore";

export type MonthlyPriceSources = { month: string; draftId?: string; sourceHash: string; candidates: MonthlyPriceCandidate[]; costs: MonthlyCost[]; warnings: string[]; scope: string[]; evidenceVersion: string };
const LIMIT = 500;
async function allOperations(operation: string, source?: string) {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("MONTHLY_PRICE_DATABASE_REQUIRED");
  const rows: Record<string, unknown>[] = [];
  for (let offset = 0; offset < 10000; offset += LIMIT) {
    let query = db.from("commerce_operation_runs").select("source_event_id,input_snapshot,result_snapshot,started_at,updated_at")
      .eq("operation_type", operation).eq("status", "SUCCEEDED").order("source_event_id").range(offset, offset + LIMIT - 1);
    if (source) query = query.eq("source", source);
    const result = await query;
    if (result.error) throw new Error("MONTHLY_PRICE_SOURCE_READ_FAILED");
    if (!Array.isArray(result.data)) throw new Error("MONTHLY_PRICE_SOURCE_SHAPE_INVALID");
    rows.push(...result.data.map(monthlyRecord));
    if (result.data.length < LIMIT) return rows;
  }
  throw new Error("MONTHLY_PRICE_SOURCE_TRUNCATED");
}
// Physical deliveries can arrive out of purchase-month order. Include the actual
// predecessors of the selected receipts even when their draft is dated later.
function priorStockDrafts(receipts: Record<string, unknown>[], selected: Record<string, unknown>[]) {
  const byKey = new Map(receipts.map(row => {
    const r = monthlyRecord(row.result_snapshot);
    return [String(r.receiptId) + ":" + r.barcode, r];
  }));
  const drafts = new Set<unknown>();
  const seen = new Set<string>();
  const pending = selected.map(row => monthlyRecord(row.result_snapshot));
  while (pending.length) {
    const r = pending.pop()!;
    const basis = monthlyRecord(r.stockBasis);
    if (!basis.previousReceiptId || !basis.openingQuantity) continue;
    const key = String(basis.previousReceiptId) + ":" + r.barcode;
    if (seen.has(key)) continue;
    seen.add(key);
    const parent = byKey.get(key);
    if (!parent) throw new Error("이전 입고의 확정 재고원가를 확인해 주세요.");
    drafts.add(parent.draftId);
    pending.push(parent);
  }
  return drafts;
}

export async function loadMonthlyPriceSources(monthInput: unknown, selectedDraft?: string, planningRead?: ReturnType<typeof loadProductPlanningSnapshot>): Promise<MonthlyPriceSources> {
  const month = monthlyMonth(monthInput);
  const [receipts, closes, preps, overrides, planning] = await Promise.all([
    allOperations("CHINA_ORDER_COMMITMENT_EVENT", "ops-center-internal-china-receipt"),
    allOperations("INTERNAL_CHINA_FORWARDER_COST_CLOSE"),
    allOperations("INTERNAL_CHINA_PURCHASE_PREP"),
    allOperations("INTERNAL_CHINA_PURCHASE_QUANTITY_OVERRIDE"),
    planningRead ?? loadProductPlanningSnapshot(),
  ]);
  const selection = selectedDraft === undefined ? {} : { draftId: purchaseRunDraftId(selectedDraft) };
  const currentReceipts = receipts.filter((row) => {
    const result = monthlyRecord(row.result_snapshot);
    return result.cycleMonth === month && (!selection.draftId || result.draftId === selection.draftId) && Number(result.receivedNow) > 0;
  });
  if (!currentReceipts.length) throw new Error("MONTHLY_PRICE_RECEIPT_REQUIRED");
  const scope = [...new Set(currentReceipts.map((row) => String(monthlyRecord(row.result_snapshot).barcode ?? "")))].sort();
  const scopeSet = new Set(scope);
  const priorDrafts = priorStockDrafts(receipts, currentReceipts);
  const currentCosts: MonthlyCost[] = [], history: MonthlyCost[] = [];
  const invalidCurrent = new Set<string>();
  const warnings: string[] = [];
  const sourceProofs: unknown[] = [];
  const grouped = new Map<string, Record<string, unknown>[]>();
  for (const row of receipts) {
    const r = monthlyRecord(row.result_snapshot);
    if (r.actualOrderEvidenceReconciled === true && !r.receiptId) continue;
    const id = String(r.draftId ?? "");
    grouped.set(id, [...(grouped.get(id) ?? []), row]);
  }
  // Historical maxima use confirmed evidence, never raw sales or inferred inventory.
  for (const [draftId, rows] of grouped) {
    const relevant = rows.some((row) => scopeSet.has(String(monthlyRecord(row.result_snapshot).barcode)));
    if (!relevant) continue;
    const monthOfDraft = String(monthlyRecord(rows[0].result_snapshot).cycleMonth);
    const selected = monthOfDraft === month && (!selection.draftId || selection.draftId === draftId);
    if (monthOfDraft > month && !priorDrafts.has(draftId)) continue;
    if (rows.some(row => monthlyRecord(row.result_snapshot).pricingVoucherHash)) {
      try {
        const costs = await pricingVoucherCosts(draftId,rows);
        history.push(...costs);
        if (selected) currentCosts.push(...costs);
        sourceProofs.push({draftId, costs, pricingVoucherHash: monthlyRecord(rows[0].result_snapshot).pricingVoucherHash});
      } catch {
        warnings.push(draftId + ":INBOUND_VOUCHER_CHANGED");
        if (selected) rows.forEach(row => invalidCurrent.add(String(monthlyRecord(row.result_snapshot).barcode)));
      }
      continue;
    }
    const closeRows = closes.filter((row) => monthlyRecord(row.result_snapshot).draftId === draftId);
    if (closeRows.length !== 1) { warnings.push(`${draftId}:MONTHLY_PRICE_FINAL_COST_REQUIRED`); if (selected) rows.forEach((row) => invalidCurrent.add(String(monthlyRecord(row.result_snapshot).barcode))); continue; }
    const storedClose = monthlyRecord(closeRows[0].result_snapshot);
    try {
      const saved = preps.filter((row) => monthlyRecord(monthlyRecord(row.result_snapshot).snapshot).draftId === draftId);
      if (saved.length !== 1) throw new Error("MONTHLY_PRICE_SAVED_DRAFT_REQUIRED");
      const snapshot = monthlyRecord(monthlyRecord(saved[0].result_snapshot).snapshot);
      const overrideMap = new Map<string, InternalChinaQuantityOverride>();
      for (const raw of [...overrides].sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))) {
        const o = monthlyRecord(raw.input_snapshot);
        if (o.draftId === draftId && !overrideMap.has(String(o.barcode))) overrideMap.set(String(o.barcode), { barcode: String(o.barcode), targetQuantity: Number(o.targetQuantity), savedAt: String(o.savedAt ?? raw.started_at) });
      }
      const draft = storedClose.paymentEvidenceHash
        ? await loadActualPurchaseCostDraft(draftId, monthOfDraft)
        : applyInternalChinaActualPurchaseCosts(applyInternalChinaQuantityOverrides({ ...snapshot, savedAt: String(saved[0].updated_at || snapshot.savedAt) } as InternalChinaPurchaseDraft, overrideMap), buildInternalChinaMonthlyPurchaseSummaryFromRows(preps, monthOfDraft));
      const storedActualCostKrw = Number(storedClose.actualCostKrw);
      const storedClosedAt = String(storedClose.closedAt ?? "");
      if (!Number.isSafeInteger(storedActualCostKrw) || storedActualCostKrw <= 0 || !Number.isFinite(Date.parse(storedClosedAt))) {
        throw new Error("MONTHLY_PRICE_FINAL_COST_REQUIRED");
      }
      const close = buildInternalChinaForwarderCostSummaryFromDraft(
        draft,
        monthOfDraft,
        storedActualCostKrw,
        storedClosedAt,
      );
      if (
        Number(storedClose.productPurchaseCostKrw) !== close.productPurchaseCostKrw ||
        Number(storedClose.domesticChinaFreightKrw) !== close.domesticChinaFreightKrw ||
        Number(storedClose.actualTotalOutflowKrw) !== close.actualTotalOutflowKrw ||
        Number(storedClose.actualMultiplier) !== close.actualMultiplier
      ) {
        if (storedClose.paymentEvidenceHash) throw new Error("MONTHLY_PRICE_CLOSED_COST_CONFLICT");
        warnings.push(`${draftId}:MONTHLY_PRICE_LEGACY_CLOSE_REBASED`);
      }
      if (storedClose.paymentEvidenceHash !== close.paymentEvidenceHash) {
        throw new Error("MONTHLY_PRICE_CLOSED_COST_CONFLICT");
      }
      const costs = monthlyCostsFromEvidence({ draft, close, receiptRows: rows });
      sourceProofs.push({ draftId, storedClose, effectiveClose: close, draft, receiptRows: rows.map((row) => ({ input: row.input_snapshot, result: row.result_snapshot })) });
      history.push(...costs);
      if (selected) currentCosts.push(...costs);
    } catch (error) {
      const message = error instanceof Error ? error.message.split(":", 1)[0] : "MONTHLY_PRICE_COST_UNVERIFIED";
      warnings.push(`${draftId}:${message}`);
      if (selected) rows.forEach((row) => invalidCurrent.add(String(monthlyRecord(row.result_snapshot).barcode)));
    }
  }
  const bases: ReceiptStockBasis[] = [];
  for (const row of receipts) {
    const result = monthlyRecord(row.result_snapshot);
    if (!scopeSet.has(String(result.barcode)) || (String(result.cycleMonth) > month && !priorDrafts.has(result.draftId)) || !result.stockBasis) continue;
    const basis = result.stockBasis as ReceiptStockBasis;
    if (basis.receiptId !== result.receiptId || basis.barcode !== result.barcode || basis.receivedQuantity !== result.receivedNow ||
        basis.receivedAt !== monthlyRecord(result.receiptCost).receivedAt || basis.modelNo !== monthlyRecord(result.receiptCost).modelNumber)
      throw new Error("입고 원가 기준점의 상품과 전표를 확인해 주세요.");
    if (basis.draftId !== result.draftId || basis.cumulativeReceived !== result.cumulativeReceived) throw new Error("입고 기준점의 발주차시를 확인해 주세요.");
    bases.push(basis);
  }
  if (bases.length) sourceProofs.push({ stockBases: bases });
  const valuedHistory = valueReceiptStock(history, bases);
  const selectedCosts = new Set(currentCosts);
  const valuedCurrent = valuedHistory.filter((_, index) => selectedCosts.has(history[index]));
  const current = scope.flatMap((barcode) => {
    if (invalidCurrent.has(barcode)) return [];
    const choices = valuedCurrent.filter((row) => row.barcode === barcode);
    if (!choices.length) return [];
    return [choices.reduce(selectReceiptSellingCost)];
  });
  const costsByCode = new Map(current.map((row) => [row.barcode, row]));
  const protectedCosts = monthlyProtectedCosts(current, valuedHistory);
  const products = planning.products.filter((product) => product.skuActive !== false);
  const keys = [...new Set(products.filter((p) => scopeSet.has(p.barcode)).flatMap((p) => (p.listings ?? []).filter((l) => l.active !== false).map((l) => String(l.goodsKey ?? ""))).filter((key) => /^\d{5,9}$/.test(key)))].sort();
  const groups = await loadShoplingProductGroupsByGoodsKey(keys);
  const candidates: MonthlyPriceCandidate[] = keys.map((goodsKey) => {
    const owners = products.flatMap((product) => (product.listings ?? []).filter((listing) => listing.active !== false && String(listing.goodsKey) === goodsKey).map((listing) => ({ product, listing })));
    let reason: string | null = null;
    if (owners.some(({ product }) => !scopeSet.has(product.barcode))) reason = "MONTHLY_PRICE_SHARED_GOODSKEY_OUTSIDE_MONTH";
    else if (owners.some(({ product }) => !costsByCode.has(product.barcode))) reason = "MONTHLY_PRICE_CONFIRMED_COST_REQUIRED";
    else if (owners.some(({ listing }) => !Number.isSafeInteger(Number(listing.unitsPerOrder)) || Number(listing.unitsPerOrder) < 1)) reason = "MONTHLY_PRICE_UNITS_PER_ORDER_REQUIRED";
    return { ...((selectedDraft || owners.every(({ product }) => costsByCode.get(product.barcode)?.stockValuedAt)) && { pricingBasis: "RECEIVED_COST" as const }), goodsKey, productName: owners[0]?.product.productName || goodsKey, productGroup: groups.get(goodsKey) ?? "",
      inventoryCostBasis: reason === "MONTHLY_PRICE_CONFIRMED_COST_REQUIRED" ? "UNKNOWN_COST" : "LEGACY_MIXED_UNRESOLVED",
      options: owners.map(({ product, listing }) => ({ barcode: product.barcode, optionId: String(listing.optionId ?? ""), productName: product.productName || product.barcode, unitsPerOrder: Number(listing.unitsPerOrder), currentCostKrw: costsByCode.get(product.barcode)?.unitCostKrw ?? 0, protectedCostKrw: protectedCosts.get(product.barcode) ?? 0 })), reason };
  });
  for (const code of scope) {
    if (candidates.some((row) => row.options.some((opt) => opt.barcode === code))) continue;
    candidates.push({ goodsKey: `UNRESOLVED:${code}`, productName: code, productGroup: "", inventoryCostBasis: "UNKNOWN_COST", options: [{ barcode: code, optionId: "", productName: code, unitsPerOrder: 0, currentCostKrw: costsByCode.get(code)?.unitCostKrw ?? 0, protectedCostKrw: protectedCosts.get(code) ?? 0 }], reason: "MONTHLY_PRICE_LISTING_MAPPING_REQUIRED" });
  }
  candidates.sort((a, b) => a.goodsKey.localeCompare(b.goodsKey));
  const evidenceVersion = evidenceHash([receipts, closes, preps, overrides], selection.draftId, month);
  return { month, ...selection, evidenceVersion, sourceHash: monthlyHash({ ...selection, policy: MONTHLY_PRICE_POLICY, month, evidenceVersion, candidates, sourceProofs, warnings: [...warnings].sort() }), candidates, costs: current, warnings, scope };
}

function scopedEvidence(groups: Record<string, unknown>[][], draftId?: string, month?: string) {
  let scoped = groups;
  if (draftId) {
    const [receipts, closes, preps, overrides] = groups;
    const receiptData = receipts.map(row => monthlyRecord(row.result_snapshot));
    const codes = new Set(receiptData.filter(r => r.draftId === draftId && Number(r.receivedNow) > 0).map(r => r.barcode));
    const related = new Set(receiptData.filter(r => codes.has(r.barcode) && Number(r.receivedNow) > 0 && String(r.cycleMonth) <= String(month)).map(r => r.draftId));
    for (const prior of priorStockDrafts(receipts, receipts.filter(row => monthlyRecord(row.result_snapshot).draftId === draftId))) related.add(prior);
    related.add(draftId);
    scoped = [
      receipts.filter(row => related.has(monthlyRecord(row.result_snapshot).draftId)),
      closes.filter(row => related.has(monthlyRecord(row.result_snapshot).draftId)),
      preps.filter(row => related.has(monthlyRecord(monthlyRecord(row.result_snapshot).snapshot).draftId)),
      overrides.filter(row => related.has(monthlyRecord(row.input_snapshot).draftId)),
    ];
  }
  return scoped;
}

function evidenceHash(groups: Record<string, unknown>[][], draftId?: string, month?: string) {
  return monthlyHash(scopedEvidence(groups, draftId, month).map((rows) => rows.map((row) => ({ id: row.source_event_id, input: row.input_snapshot, result: row.result_snapshot })).sort((a, b) => String(a.id).localeCompare(String(b.id)))));
}
export async function assertMonthlyEvidenceUnchanged(expected: string, scope?: Pick<MonthlyPriceSources, "draftId" | "month">) {
  const groups = await Promise.all([
    allOperations("CHINA_ORDER_COMMITMENT_EVENT", "ops-center-internal-china-receipt"),
    allOperations("INTERNAL_CHINA_FORWARDER_COST_CLOSE"),
    allOperations("INTERNAL_CHINA_PURCHASE_PREP"),
    allOperations("INTERNAL_CHINA_PURCHASE_QUANTITY_OVERRIDE"),
  ]);
  const [relevantReceipts] = scopedEvidence(groups, scope?.draftId, scope?.month);
  const voucherRows = relevantReceipts.filter(row => monthlyRecord(row.result_snapshot).pricingVoucherHash);
  for (const id of new Set(voucherRows.map(row => String(monthlyRecord(row.result_snapshot).draftId)))) {
    await pricingVoucherCosts(id, groups[0].filter(row => monthlyRecord(row.result_snapshot).draftId === id &&
      Number(monthlyRecord(row.result_snapshot).receivedNow) > 0));
  }
  if (evidenceHash(groups, scope?.draftId, scope?.month) !== expected) throw new Error("MONTHLY_PRICE_SOURCE_CHANGED");
}
