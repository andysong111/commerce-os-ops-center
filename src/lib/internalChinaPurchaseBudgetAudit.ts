import { loadChinaOrderLedger } from "@/lib/chinaOrderLedger";
import {
  loadInternalChinaPurchaseDraft,
  type InternalChinaPurchaseDraft,
} from "@/lib/internalChinaPurchaseDraft";
import {
  monthlyPurchaseCycleForMonth,
} from "@/lib/monthlyPurchasePolicy";
import {
  DEFAULT_PURCHASE_COST_MULTIPLIER,
  calculateProductOrderBudget,
} from "@/lib/productDecisionEngine/portfolio";
import { loadProductPlanningSnapshot } from "@/lib/productDecisionLiveRefresh";
import { loadProductMasterInventoryCostReadiness } from "@/lib/productMasterInventoryCostReadiness";
import { loadCalendarMonthNormalRevenue } from "@/lib/shopling/calendarMonthRevenue";
import { loadCanonicalPurchaseShadow } from "@/lib/stage8CanonicalPurchaseShadow";
import { loadVerifiedPurchaseCycleSpend } from "@/lib/purchaseCyclePreflightSpend";
import { effectivePurchaseUnitCostKrw } from "@/lib/verifiedPurchaseCostEvidence";
import { calculateInternalChinaPurchaseCostSummary } from "@/lib/internalChinaPurchaseCostMath";

const SOURCE_SYSTEM = "fast-purchase-mvp";

export type InternalChinaPurchaseBudgetAuditStatus =
  | "WITHIN_BUDGET"
  | "OVER_BUDGET"
  | "COST_REVIEW";

export type InternalChinaPurchaseBudgetAuditLine = {
  barcode: string;
  quantity: number;
  referenceUnitCostKrw: number;
  actualUnitPriceCny: number;
  actualUnitCostKrw: number;
  effectiveUnitCostKrw: number;
  costSource: "ACTUAL_1688" | "REFERENCE" | "MISSING";
  estimatedProductCostKrw: number;
  engineRecommendedQuantity: number;
  engineExpectedCostKrw: number;
  quantityDeltaFromEngine: number;
};

export type InternalChinaPurchaseBudgetAudit = {
  generatedAt: string;
  analysisAsOf: string | null;
  cycleMonth: string;
  budgetMonth: string;
  budgetMonthRangeStart: string;
  budgetMonthRangeEnd: string;
  budgetMonthRevenueKrw: number;
  budgetRevenueError: string | null;
  sourceWarnings: string[];
  basisLabel: string;
  recent30RevenueKrw: number;
  grossCogsBudgetKrw: number;
  currentMonthAccrualKrw: number;
  cumulativeAccruedBudgetKrw: number;
  recordedOrderedSpendKrw: number;
  accrualStartMonth: string;
  paymentFeeMultiplier: number;
  appliedKrwPerCny: number;
  planningFx?: InternalChinaPurchaseDraft["planningFx"];
  purchaseCostMultiplier: number;
  productOrderBudgetKrw: number;
  engineExpectedSpendKrw: number;
  selectedDraftEstimatedProductCostKrw: number;
  selectedDraftEstimatedPaymentKrw: number;
  selectedDraftDomesticChinaFreightKrw: number;
  selectedDraftEstimatedLandedCostKrw: number;
  selectedDraftBudgetRemainingKrw: number;
  selectedDraftBudgetOverKrw: number;
  selectedDraftBudgetUtilizationPercent: number;
  allActiveDraftEstimatedProductCostKrw: number;
  otherActiveDraftEstimatedProductCostKrw: number;
  otherActiveDraftQuantity: number;
  otherActiveDraftCount: number;
  missingCostBarcodes: string[];
  actualPriceCount: number;
  referencePriceCount: number;
  quantityChangedFromEngineCount: number;
  quantityAboveEngineCount: number;
  quantityBelowEngineCount: number;
  status: InternalChinaPurchaseBudgetAuditStatus;
  lines: InternalChinaPurchaseBudgetAuditLine[];
};

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

function barcode(value: unknown) {
  return text(value).toUpperCase().replace(/\s+/g, "");
}

function money(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function decimal(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function quantity(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

export async function loadInternalChinaPurchaseBudgetAudit(
  draftId: string,
  options?: {
    draft?: InternalChinaPurchaseDraft;
    ledger?: Awaited<ReturnType<typeof loadChinaOrderLedger>>;
  },
): Promise<InternalChinaPurchaseBudgetAudit> {
  // The budget month belongs to the Draft's explicit purchase cycle. A Draft
  // created early for October must still use September, even on September 30.
  const draft = options?.draft ?? await loadInternalChinaPurchaseDraft(draftId, {
    ledger: options?.ledger,
  });
  const cycle = monthlyPurchaseCycleForMonth(draft.cycleMonth);

  const [shadowRead, planningRead, inventoryCost, ledger, calendarRevenue, carryoverRead] = await Promise.all([
    loadCanonicalPurchaseShadow()
      .then((value) => ({ value, warning: null as string | null }))
      .catch(() => ({
        value: null,
        warning:
          "최근 판매·추천 수량 참고자료를 불러오지 못했습니다. 발주초안은 열리지만 해당 비교값은 0으로 표시됩니다.",
      })),
    loadProductPlanningSnapshot()
      .then((value) => ({ value, warning: null as string | null }))
      .catch(() => ({
        value: null,
        warning:
          "상품 기준원가 자료를 불러오지 못했습니다. 실제 위안단가 입력 전에는 원가 확인이 필요합니다.",
      })),
    loadProductMasterInventoryCostReadiness().catch(() => null),
    options?.ledger ? Promise.resolve(options.ledger) : loadChinaOrderLedger(),
    loadCalendarMonthNormalRevenue(cycle.budgetMonth)
      .then((value) => ({ value, error: null as string | null }))
      .catch((error) => ({
        value: null,
        error:
          error instanceof Error
            ? error.message
            : "CALENDAR_MONTH_REVENUE_UNAVAILABLE",
      })),
    loadVerifiedPurchaseCycleSpend(draft.cycleMonth)
      .then((value) => ({ value, error: null as string | null }))
      .catch((error) => ({
        value: null,
        error: error instanceof Error ? error.message : "CYCLE_BUDGET_CARRYOVER_UNAVAILABLE",
      })),
  ]);

  const shadow = shadowRead.value;
  const planning = planningRead.value;
  const sourceWarnings = [shadowRead.warning, planningRead.warning].filter(
    (warning): warning is string => Boolean(warning),
  );
  const snapshot = shadow?.snapshot;
  const recent30RevenueKrw = money(shadow?.recent30Revenue);
  const budgetMonthRevenueKrw = money(calendarRevenue.value?.revenueKrw);
  const currentMonthAccrualKrw = money(budgetMonthRevenueKrw / 2);
  const cumulativeAccruedBudgetKrw = money(carryoverRead.value?.accruedGrossBudgetKrw);
  const recordedOrderedSpendKrw = money(carryoverRead.value?.recordedSpendKrw);
  const grossCogsBudgetKrw = draft.manualRun?.cashLimitKrw ?? (carryoverRead.value
    ? money(carryoverRead.value.availableCashKrw)
    : currentMonthAccrualKrw);
  const paymentFeeMultiplier = draft.paymentFeeMultiplier;
  const purchaseCostMultiplier = DEFAULT_PURCHASE_COST_MULTIPLIER;
  const productOrderBudgetKrw = money(
    calculateProductOrderBudget(
      grossCogsBudgetKrw,
      purchaseCostMultiplier,
      paymentFeeMultiplier,
    ),
  );
  const engineExpectedSpendKrw = money(snapshot?.expectedSpend);

  const planningByBarcode = new Map(
    (planning?.products ?? [])
      .filter((row) => row.skuActive !== false)
      .map((row) => [barcode(row.barcode), row] as const),
  );
  const inventoryCostByBarcode = new Map(
    (inventoryCost?.rows ?? [])
      .map((row) => [barcode(row.barcode), row] as const)
      .filter(([key]) => Boolean(key)),
  );
  const engineByBarcode = new Map(
    (snapshot?.products ?? [])
      .map((row) => [barcode(row.barcode), row] as const)
      .filter(([key]) => Boolean(key)),
  );

  function referenceUnitCostKrw(key: string) {
    const verifiedPurchaseCost = effectivePurchaseUnitCostKrw(
      inventoryCostByBarcode.get(key),
      Date.now(),
    );
    if (verifiedPurchaseCost > 0) return verifiedPurchaseCost;
    const profile = planningByBarcode.get(key);
    const stored = money(profile?.latestCostKrw);
    if (stored > 0) return stored;
    const engine = engineByBarcode.get(key);
    const recommended = quantity(engine?.recommendedQty);
    const expectedCost = money(engine?.expectedCost);
    return recommended > 0 && expectedCost > 0
      ? Math.round(expectedCost / recommended)
      : 0;
  }

  const exactProductCostByBarcode = new Map<string, number>();
  const lines: InternalChinaPurchaseBudgetAuditLine[] = draft.lines.map((line) => {
    const key = barcode(line.barcode);
    const referenceUnitCost = referenceUnitCostKrw(key);
    const actualUnitPriceCny = decimal(line.unitPriceCny);
    const actualUnitCostKrw = money(
      actualUnitPriceCny * draft.exchangeRateKrwPerCny,
    );
    const effectiveUnitCostKrw = actualUnitPriceCny > 0
      ? actualUnitCostKrw
      : referenceUnitCost;
    const costSource: InternalChinaPurchaseBudgetAuditLine["costSource"] =
      actualUnitPriceCny > 0
        ? "ACTUAL_1688"
        : referenceUnitCost > 0
          ? "REFERENCE"
          : "MISSING";
    const engine = engineByBarcode.get(key);
    const engineRecommendedQuantity = quantity(engine?.recommendedQty);
    const engineExpectedCostKrw = money(engine?.expectedCost);
    const exactProductCostKrw = actualUnitPriceCny > 0
      ? actualUnitPriceCny * draft.exchangeRateKrwPerCny * quantity(line.quantity)
      : referenceUnitCost * quantity(line.quantity);
    exactProductCostByBarcode.set(key, exactProductCostKrw);
    return {
      barcode: key,
      quantity: quantity(line.quantity),
      referenceUnitCostKrw: referenceUnitCost,
      actualUnitPriceCny,
      actualUnitCostKrw,
      effectiveUnitCostKrw,
      costSource,
      estimatedProductCostKrw: money(exactProductCostKrw),
      engineRecommendedQuantity,
      engineExpectedCostKrw,
      quantityDeltaFromEngine:
        quantity(line.quantity) - engineRecommendedQuantity,
    };
  });

  const missingCostBarcodes = lines
    .filter((line) => line.costSource === "MISSING")
    .map((line) => line.barcode);
  const actualPriceCount = lines.filter(
    (line) => line.costSource === "ACTUAL_1688",
  ).length;
  const referencePriceCount = lines.filter(
    (line) => line.costSource === "REFERENCE",
  ).length;
  const actualCostSummary = calculateInternalChinaPurchaseCostSummary({
    lines: draft.lines,
    exchangeRateKrwPerCny: draft.exchangeRateKrwPerCny,
    paymentFeeMultiplier,
    internalOrderCostMultiplier: purchaseCostMultiplier,
  });
  const everyDraftLineHasActualPrice = actualPriceCount === lines.length;
  // Round only after summing the Draft. Rounding every unit before quantity
  // multiplication caused the upper audit to drift from the lower workspace.
  const referenceBackfilledProductCostKrwExact = lines.reduce(
    (sum, line) => sum + (exactProductCostByBarcode.get(line.barcode) ?? 0),
    0,
  );
  const selectedDraftExactProductCostKrw = everyDraftLineHasActualPrice
    ? actualCostSummary.productCostKrwExact
    : referenceBackfilledProductCostKrwExact;
  const selectedDraftExactDomesticChinaFreightKrw =
    actualCostSummary.domesticChinaAdjustmentKrwExact;
  const selectedDraftEstimatedProductCostKrw = everyDraftLineHasActualPrice
    ? actualCostSummary.productCostKrw
    : money(selectedDraftExactProductCostKrw);
  const selectedDraftDomesticChinaFreightKrw =
    actualCostSummary.domesticChinaAdjustmentKrw;
  const estimatedPaymentKrwExact = everyDraftLineHasActualPrice
    ? actualCostSummary.actualOrderCostKrwExact
    : Math.max(0, selectedDraftExactProductCostKrw + selectedDraftExactDomesticChinaFreightKrw) *
      paymentFeeMultiplier;
  const selectedDraftEstimatedLandedCostKrw = everyDraftLineHasActualPrice
    ? actualCostSummary.internalBaseCostKrw
    : money(estimatedPaymentKrwExact * purchaseCostMultiplier);
  const budgetBasisKrwExact = draft.planningFx
    ? estimatedPaymentKrwExact
    : selectedDraftExactProductCostKrw;
  const selectedDraftBudgetRemainingKrw = Math.max(
    0,
    productOrderBudgetKrw - budgetBasisKrwExact,
  );
  const selectedDraftBudgetOverKrw = Math.max(
    0,
    budgetBasisKrwExact - productOrderBudgetKrw,
  );
  const selectedDraftBudgetUtilizationPercent =
    productOrderBudgetKrw > 0
      ? Math.round(
          (budgetBasisKrwExact / productOrderBudgetKrw) *
            10_000,
        ) / 100
      : 0;

  const activeCommitments = ledger.commitments.filter(
    (row) =>
      row.sourceSystem === SOURCE_SYSTEM &&
      row.openQuantity > 0 &&
      row.sourceRunId,
  );
  const activeDraftIds = new Set(
    activeCommitments.map((row) => text(row.sourceRunId)).filter(Boolean),
  );
  let allActiveDraftEstimatedProductCostKrw = 0;
  let otherActiveDraftEstimatedProductCostKrw = 0;
  let otherActiveDraftQuantity = 0;
  for (const commitment of activeCommitments) {
    // Other Drafts are only a collision warning here. Their detailed 1688 prep
    // may not be saved, so use the stable reference cost for this side panel.
    const unitCost = referenceUnitCostKrw(barcode(commitment.barcode));
    const estimated = money(unitCost * quantity(commitment.openQuantity));
    allActiveDraftEstimatedProductCostKrw += estimated;
    if (text(commitment.sourceRunId) !== draft.draftId) {
      otherActiveDraftEstimatedProductCostKrw += estimated;
      otherActiveDraftQuantity += quantity(commitment.openQuantity);
    }
  }

  const quantityChangedFromEngineCount = lines.filter(
    (line) => line.quantityDeltaFromEngine !== 0,
  ).length;
  const quantityAboveEngineCount = lines.filter(
    (line) => line.quantityDeltaFromEngine > 0,
  ).length;
  const quantityBelowEngineCount = lines.filter(
    (line) => line.quantityDeltaFromEngine < 0,
  ).length;

  const status: InternalChinaPurchaseBudgetAuditStatus =
    sourceWarnings.length > 0 ||
    calendarRevenue.error || carryoverRead.error ||
    budgetMonthRevenueKrw <= 0 ||
    missingCostBarcodes.length > 0 ||
    productOrderBudgetKrw <= 0
      ? "COST_REVIEW"
      : selectedDraftBudgetOverKrw > 0
        ? "OVER_BUDGET"
        : "WITHIN_BUDGET";

  const budgetRange = calendarRevenue.value?.range ?? cycle.budgetRange;

  return {
    generatedAt: new Date().toISOString(),
    analysisAsOf: shadow?.analysisAsOf ?? null,
    cycleMonth: cycle.cycleMonth,
    budgetMonth: cycle.budgetMonth,
    budgetMonthRangeStart: budgetRange.start,
    budgetMonthRangeEnd: budgetRange.end,
    budgetMonthRevenueKrw,
    budgetRevenueError: calendarRevenue.error,
    sourceWarnings: [...sourceWarnings, ...(carryoverRead.error ? [`누적 발주 가능 금액 확인 실패: ${carryoverRead.error}`] : [])],
    basisLabel: `${carryoverRead.value?.accrualStartMonth ?? cycle.budgetMonth}~${carryoverRead.value?.accrualEndMonth ?? cycle.budgetMonth} 월별 정상매출${carryoverRead.value?.accruedAblyShippingDeductionKrw ? `에서 에이블리 ${carryoverRead.value.accruedAblyOrderCount.toLocaleString("ko-KR")}건 × 3,000원 차감 후` : "의"} 50% 누적 ${cumulativeAccruedBudgetKrw.toLocaleString("ko-KR")}원 - 실제 주문완료 ${recordedOrderedSpendKrw.toLocaleString("ko-KR")}원`,
    recent30RevenueKrw,
    grossCogsBudgetKrw,
    currentMonthAccrualKrw,
    cumulativeAccruedBudgetKrw,
    recordedOrderedSpendKrw,
    accrualStartMonth: carryoverRead.value?.accrualStartMonth ?? cycle.budgetMonth,
    paymentFeeMultiplier,
    appliedKrwPerCny: draft.exchangeRateKrwPerCny * draft.paymentFeeMultiplier,
    planningFx: draft.planningFx,
    purchaseCostMultiplier,
    productOrderBudgetKrw,
    engineExpectedSpendKrw,
    selectedDraftEstimatedProductCostKrw,
    selectedDraftEstimatedPaymentKrw: money(estimatedPaymentKrwExact),
    selectedDraftDomesticChinaFreightKrw,
    selectedDraftEstimatedLandedCostKrw,
    selectedDraftBudgetRemainingKrw,
    selectedDraftBudgetOverKrw,
    selectedDraftBudgetUtilizationPercent,
    allActiveDraftEstimatedProductCostKrw,
    otherActiveDraftEstimatedProductCostKrw,
    otherActiveDraftQuantity,
    otherActiveDraftCount: Math.max(
      0,
      activeDraftIds.size - (activeDraftIds.has(draft.draftId) ? 1 : 0),
    ),
    missingCostBarcodes,
    actualPriceCount,
    referencePriceCount,
    quantityChangedFromEngineCount,
    quantityAboveEngineCount,
    quantityBelowEngineCount,
    status,
    lines,
  };
}
