import {
  DEFAULT_PAYMENT_FEE_MULTIPLIER,
  DEFAULT_PURCHASE_COST_MULTIPLIER,
} from "@/lib/productDecisionEngine/portfolio";
import { managedReceiptStockForPlanning } from "./receiptStockStore";
import { loadCanonicalPurchaseShadow } from "@/lib/stage8CanonicalPurchaseShadow";
import {
  loadProductMasterInventoryCostReadiness,
  type ProductMasterInventoryCostRow,
} from "@/lib/productMasterInventoryCostReadiness";
import { calculateNetRequirement } from "@/lib/productDecisionEngine/netRequirement";
import { comparePurchaseStrategyPriority } from "@/lib/productDecisionEngine/purchaseStrategyPolicy";
import type { SalesOrderGroup } from "@/lib/productDecisionEngine/salesOrder";
import { loadProductPlanningSnapshot } from "@/lib/productDecisionLiveRefresh";
import {
  completedChinaOrderReceiptsByBarcode,
  loadChinaOrderLedger,
  recommendationCommitmentsByBarcode,
  safeReplacementCycleDraftCommitments,
} from "@/lib/chinaOrderLedger";
import { monthlyPurchaseCycleFor } from "@/lib/monthlyPurchasePolicy";
import {
  purchaseCostReadyForExecution,
  purchaseCostEvidenceSource,
  purchaseCostEvidenceAt,
  effectivePurchaseUnitCostKrw,
  usesCanonicalPurchaseCostContract,
} from "@/lib/verifiedPurchaseCostEvidence";
import type { PostApplyCanonicalReconciliation } from "@/lib/stage8PostApplyCanonicalReconciliation";
import { loadProductLaunchPurchaseMetadataByBarcode } from "@/lib/productLaunchPurchaseMetadata";
import {
  buildPurchaseCandidateOmissionReview,
  type PurchaseCandidateOmissionReviewRow,
} from "@/lib/purchaseCandidateOmissionAudit";
import {
  loadLatestInventoryStockEstimates,
} from "@/lib/inventoryStockEstimateBaselines";
import {
  loadLatestInventoryStocktakeBaselines,
} from "@/lib/inventoryStocktakeBaselines";
import {
  applyOperatorInventoryEstimate,
  currentOperatorInventoryEstimate,
  estimatedInventoryForStockBand,
  type ProductMasterInventoryEstimateOverlayRow,
} from "@/lib/inventoryStockEstimateOverlay";
import type { InventoryStockBand } from "@/lib/inventoryStockBulkInput";

export type InventoryOperatingMode =
  | "VERIFIED"
  | "PROVISIONAL"
  | "REVIEW"
  | "MISSING";

export type InventoryVerificationPriorityRow = {
  skuId?: string | null;
  barcode: string;
  name: string;
  modelNo: string | null;
  purchaseStatus: SalesOrderGroup;
  originalPurchaseStatus: string;
  demandTarget: number;
  preGateRecommendedQty: number;
  entrySignals: string[];
  recommendedQty: number;
  originalRecommendedQty: number;
  moq: number;
  cartonQuantity: number;
  bundleUnit: number;
  planningUnitCostKrw: number;
  expectedCost: number;
  priorityScore: number;
  revenueQualifiedMonthCount: number;
  averageMonthlyRevenueKrw: number;
  revenueQualificationLabel: string;
  risingStrength: "NONE" | "MILD" | "MODERATE" | "STRONG";
  newProduct: boolean;
  newProductProtectedUntil: string | null;
  targetCoverageMonths: number;
  manualHeroCoverageReview: boolean;
  permanentlyDiscontinued: boolean;
  discontinuationReviewCandidate: boolean;
  weightedClaimRate: number;
  claimPenaltyPoints: number;
  averageSellingPriceKrw: number;
  highValueConsistentBonusPoints: number;
  inventoryQuantity: number;
  operatorStockBand: "OUT" | "LOW" | "NORMAL" | "HIGH" | null;
  inventoryMode: InventoryOperatingMode;
  inventoryVerified: boolean;
  inventoryVerification: string;
  inventoryRequiresReview: boolean;
  initialZeroUnverified: boolean;
  inventoryBaselineKind: string | null;
  movementCount: number;
  inboundMovementCount: number;
  openCommitment: number;
  recentCycleReceivedQuantity: number;
  recentCycleReceivedAt: string | null;
  recentReceiptCoverageApplied: boolean;
  hasConfirmedReceiptCost: boolean;
  latestConfirmedReceiptAt: string | null;
  latestConfirmedReceiptCostKrw: number;
  purchaseCostEvidenceCount: number;
  hasVerifiedPurchaseCost: boolean;
  verifiedPurchaseCostReady: boolean;
  purchaseCostTrustSource: string;
  verifiedPurchaseUnitCostKrw: number;
  verifiedPurchaseCostAt: string | null;
  purchaseProtectedCostKrw: number;
  protectedCostKrw: number;
  inventoryCalculationUsable: boolean;
  executionInventoryEligible: boolean;
  advisoryOnly: boolean;
  action:
    | "NONE"
    | "LEDGER_REVIEW_REQUIRED"
    | "PROVISIONAL_DECISION_EVIDENCE_REQUIRED"
    | "RECENT_RECEIPT_COVERED"
    | "COST_CONFIRMATION_REQUIRED";
  operationallyReady: boolean;
};

export type InventoryVerificationPriority = {
  generatedAt: string;
  state: "READY" | "BLOCKED";
  message: string;
  purchaseShadowReady: boolean;
  managedActiveSkuCount: number;
  purchaseRecommendationCount: number;
  operationallyReadyPurchaseCount: number;
  blockedPurchaseRecommendationCount: number;
  provisionalPurchaseCount: number;
  provisionalExecutionBlockedCount: number;
  verifiedPurchaseCount: number;
  reviewInventoryCount: number;
  operatorEstimateCount: number;
  totalExpectedSpend: number;
  operationallyReadyExpectedSpend: number;
  blockedExpectedSpend: number;
  omissionReviewCount: number;
  omissionBlockingCount: number;
  omissionPreparationCount: number;
  omissionAuditError: string | null;
  omissionReviewRows: PurchaseCandidateOmissionReviewRow[];
  stocktakeRequiredCount: 0;
  writesEnabled: false;
  // Optional for old stored reports; the preflight fails closed when absent.
  // Carries the existing shadow provenance without another expensive load.
  source?: {
    analysisAsOf: string | null;
    planningContentFingerprint: string;
    shadowPlanningContentFingerprint: string | null;
    canonicalContentFingerprint: string | null;
    reconciliationFingerprint: string | null;
    cycleMonth: string;
    budgetMonth: string;
    budgetKrw: number | null;
    inventoryGeneratedAt?: string;
    inventoryContentFingerprint?: string;
    grossBudgetKrw?: number;
    paymentFeeMultiplier?: number;
    purchaseCostMultiplier?: number;
    comparisonAvailable: boolean;
    sameAnalysisAsOf: boolean;
    blockerKeys: string[];
    purchaseStrategyConfigVersion?: number | null;
    purchaseStrategyPolicySnapshot?: string | null;
  };
  rows: InventoryVerificationPriorityRow[];
};

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

function number(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function integer(value: unknown) {
  return Math.max(0, Math.round(number(value)));
}

function barcode(value: unknown) {
  return text(value).toUpperCase().replace(/\s+/g, "");
}

function purchaseStrategyMonthlyRevenueThreshold(
  policySnapshot: string | null,
) {
  if (!policySnapshot) return undefined;
  try {
    const policy = JSON.parse(policySnapshot) as {
      monthlyRevenueThresholdKrw?: unknown;
    };
    const threshold = Number(policy.monthlyRevenueThresholdKrw);
    return Number.isFinite(threshold) && threshold > 0
      ? Math.round(threshold)
      : undefined;
  } catch {
    return undefined;
  }
}

function inventoryByBarcode(rows: ProductMasterInventoryEstimateOverlayRow[]) {
  return new Map(rows.map((row) => [barcode(row.barcode), row]));
}

function planningByBarcode(
  products: Awaited<ReturnType<typeof loadProductPlanningSnapshot>>["products"],
) {
  return new Map(
    products
      .filter((row) => row.skuActive !== false)
      .map((row) => [barcode(row.barcode), row] as const),
  );
}

function inventoryMode(
  row: ProductMasterInventoryCostRow | undefined,
): InventoryOperatingMode {
  if (!row) return "MISSING";
  if (row.inventoryRequiresReview || row.inventoryVerification === "REVIEW") {
    return "REVIEW";
  }
  if (row.inventoryVerified) return "VERIFIED";
  return "PROVISIONAL";
}

function actionFor(row: ProductMasterInventoryCostRow | undefined, now: number) {
  const mode = inventoryMode(row);
  if (mode === "MISSING" || mode === "REVIEW") {
    return "LEDGER_REVIEW_REQUIRED" as const;
  }
  if (mode === "PROVISIONAL") {
    return "PROVISIONAL_DECISION_EVIDENCE_REQUIRED" as const;
  }
  if (!purchaseCostReadyForExecution(row, now)) {
    return "COST_CONFIRMATION_REQUIRED" as const;
  }
  return "NONE" as const;
}

function salesOrderGroup(value: unknown): SalesOrderGroup {
  const normalized = text(value);
  if (
    normalized === "발주 추천" ||
    normalized === "소량 검토" ||
    normalized === "발주 보류" ||
    normalized === "데이터 부족"
  ) {
    return normalized;
  }
  return "발주 보류";
}

function expectedCostForQuantity(
  previousCost: unknown,
  previousQuantity: unknown,
  nextQuantity: number,
) {
  const quantity = integer(previousQuantity);
  const cost = integer(previousCost);
  if (!quantity || !cost || !nextQuantity) return 0;
  return Math.round((cost / quantity) * nextQuantity);
}

export async function loadInventoryVerificationPriority(
  cycleAsOf: Date | string = new Date(),
  options: {
    excludeCommitmentDraftId?: string | null;
    externalRequestTimeoutMs?: number;
    reconciliation?: PostApplyCanonicalReconciliation;
    operatorStockBandUpdates?: readonly {
      barcode: string;
      stockBand: InventoryStockBand;
    }[];
    operatorStockBandOccurredAt?: string | null;
  } = {},
): Promise<InventoryVerificationPriority> {
  const cycle = monthlyPurchaseCycleFor(cycleAsOf);
  const replacementCommitments = options.excludeCommitmentDraftId
    ? loadChinaOrderLedger().then((ledger) => {
        if (ledger.error) {
          throw new Error("PURCHASE_REPLACEMENT_DRAFT_LEDGER_UNAVAILABLE");
        }
        const exclusions = safeReplacementCycleDraftCommitments(
          ledger.commitments,
          options.excludeCommitmentDraftId!,
        );
        return recommendationCommitmentsByBarcode(
          ledger.commitments,
          exclusions,
        );
      })
    : Promise.resolve(null);
  const purchaseShadowPromise = replacementCommitments.then((commitments) =>
    loadCanonicalPurchaseShadow(
      cycleAsOf,
      {
        ...(commitments ? { commitmentOverride: commitments } : {}),
        externalRequestTimeoutMs: options.externalRequestTimeoutMs,
        reconciliation: options.reconciliation,
      },
    ),
  );
  const [
    resolvedPurchaseShadow,
    inventoryReadiness,
    planning,
    recentReceipts,
    purchaseMetadata,
    stockEstimates,
    exactStocktakes,
    managedStock,
  ] = await Promise.all([
    purchaseShadowPromise,
    loadProductMasterInventoryCostReadiness({
      requestTimeoutMs: options.externalRequestTimeoutMs,
    }),
    loadProductPlanningSnapshot({
      requestTimeoutMs: options.externalRequestTimeoutMs,
    }),
    completedChinaOrderReceiptsByBarcode(cycle.budgetMonth),
    loadProductLaunchPurchaseMetadataByBarcode(),
    loadLatestInventoryStockEstimates(),
    loadLatestInventoryStocktakeBaselines(),
    managedReceiptStockForPlanning(),
  ]);
  const purchaseShadow = resolvedPurchaseShadow;
  const now = Date.now();
  const purchaseProducts = purchaseShadow.snapshot?.products ?? [];
  const currentStockBands = new Map(
    (options.operatorStockBandUpdates ?? []).map((row) => [
      barcode(row.barcode),
      row.stockBand,
    ] as const),
  );
  const inventoryRows = inventoryReadiness.rows.map((row) => {
    const key = barcode(row.barcode);
    return managedStock(row) ?? applyOperatorInventoryEstimate(
      row,
      currentOperatorInventoryEstimate(
        stockEstimates.get(key),
        currentStockBands.get(key),
        options.operatorStockBandOccurredAt,
      ),
      exactStocktakes.get(key),
    );
  });
  const inventoryIndex = inventoryByBarcode(inventoryRows);
  const operatorEstimateCount = inventoryRows.filter(
    (row) => row.inventoryBaselineKind === "OPERATOR_ESTIMATE",
  ).length;
  const planningIndex = planningByBarcode(planning.products);

  const rows: InventoryVerificationPriorityRow[] = purchaseProducts
    .map((product) => {
      const key = barcode(product.barcode);
      const inventory = inventoryIndex.get(key);
      const profile = planningIndex.get(key);
      const mode = inventoryMode(inventory);
      const inventoryCalculationUsable =
        mode === "VERIFIED" || mode === "PROVISIONAL";
      const executionInventoryEligible = mode === "VERIFIED";
      const advisoryOnly = mode === "PROVISIONAL";
      // The canonical status may already be reduced by the legacy portfolio
      // budget. Stage 8 must start from the demand decision and apply the
      // current inventory/commitment/budget exactly once.
      const originalGroup = salesOrderGroup(
        product.demandStatus ?? product.status,
      );
      const originalRecommendedQty = integer(product.recommendedQty);
      const demandTarget = integer(
        product.rawRecommendedQty ?? product.recommendedQty,
      );
      const operatorStockBand = inventory?.operatorStockBand ?? null;
      const bandInventoryQuantity = estimatedInventoryForStockBand(
        demandTarget,
        operatorStockBand,
      );
      const planningInventoryQuantity =
        bandInventoryQuantity === null
          ? integer(inventory?.inventoryQuantity)
          : bandInventoryQuantity;
      const preGateDemandTarget = integer(
        product.preGateDemandTarget ?? product.forecastUnits,
      );
      const preGateBandInventoryQuantity = estimatedInventoryForStockBand(
        preGateDemandTarget,
        operatorStockBand,
      );
      const preGatePlanningInventoryQuantity =
        preGateBandInventoryQuantity === null
          ? integer(inventory?.inventoryQuantity)
          : preGateBandInventoryQuantity;
      const openCommitment = integer(product.openCommitment);
      const recentReceipt = recentReceipts.receipts.get(key);
      const recentCycleReceivedQuantity = integer(recentReceipt?.quantity);
      const latestInventoryInboundAt = inventory?.lastInboundAt ?? null;
      const recentReceiptCoverageApplied = Boolean(
        inventoryCalculationUsable &&
        recentCycleReceivedQuantity > 0 &&
        recentReceipt?.latestReceivedAt &&
        (!latestInventoryInboundAt ||
          Date.parse(recentReceipt.latestReceivedAt) >
          Date.parse(latestInventoryInboundAt)),
      );
      const moq = Math.max(1, integer(profile?.moq) || 1);
      const cartonQuantity = Math.max(
        1,
        integer(profile?.cartonQuantity) || 1,
      );
      const bundleUnit = Math.max(1, integer(profile?.bundleUnit) || 5);
      const net = calculateNetRequirement({
        demandTarget,
        originalGroup,
        inventoryKnown: inventoryCalculationUsable,
        availableQuantity: inventoryCalculationUsable
          ? planningInventoryQuantity
          : 0,
        reservedQuantity: 0,
        incomingQuantity: 0,
        ledgerCommitment:
          openCommitment +
          (recentReceiptCoverageApplied ? recentCycleReceivedQuantity : 0),
        moq,
        cartonQuantity,
      });
      // The completed-month strategy gate can intentionally reduce the
      // canonical demand target to zero. The read-only strategy lab also
      // needs the explicit pre-gate strategy demand, but it must deduct the same
      // inventory, open commitments and recent receipts before simulating a
      // recovery strategy.
      const preGateNet = calculateNetRequirement({
        demandTarget: preGateDemandTarget,
        originalGroup,
        inventoryKnown: inventoryCalculationUsable,
        availableQuantity: inventoryCalculationUsable
          ? preGatePlanningInventoryQuantity
          : 0,
        reservedQuantity: 0,
        incomingQuantity: 0,
        ledgerCommitment:
          openCommitment +
          (recentReceiptCoverageApplied ? recentCycleReceivedQuantity : 0),
        moq,
        cartonQuantity,
      });
      const purchaseStatus = net.group;
      const action =
        recentReceiptCoverageApplied &&
        originalGroup === "발주 추천" &&
        purchaseStatus !== "발주 추천"
          ? ("RECENT_RECEIPT_COVERED" as const)
          : actionFor(inventory, now);
      const recommendedQty = net.recommendedQuantity;
      // Preserve the canonical planning cost even when a completed-month gate
      // reduces the saved recommendation to zero. The read-only strategy lab
      // can then price a safely restored pre-gate quantity without treating it
      // as a free item or silently filtering it out.
      const planningUnitCostKrw = Math.max(
        0,
        integer(profile?.latestCostKrw),
        integer(product.unitCost),
        originalRecommendedQty > 0
          ? Math.round(integer(product.expectedCost) / originalRecommendedQty)
          : 0,
      );
      const expectedCost = expectedCostForQuantity(
        product.expectedCost,
        originalRecommendedQty,
        recommendedQty,
      );
      const operationallyReady =
        purchaseStatus === "발주 추천" &&
        action === "NONE" &&
        executionInventoryEligible;

      return {
        skuId: text(profile?.skuId || inventory?.skuId) || null,
        barcode: key,
        name: text(product.name),
        modelNo: product.modelNo ? text(product.modelNo) : null,
        purchaseStatus,
        originalPurchaseStatus: originalGroup,
        demandTarget,
        preGateRecommendedQty: preGateNet.recommendedQuantity,
        entrySignals: Array.isArray(product.entrySignals)
          ? product.entrySignals.map((value) => text(value)).filter(Boolean)
          : [],
        recommendedQty,
        originalRecommendedQty,
        moq,
        cartonQuantity,
        bundleUnit,
        planningUnitCostKrw,
        expectedCost,
        priorityScore: integer(product.score?.total),
        revenueQualifiedMonthCount: integer(
          product.purchaseStrategy?.history.qualifiedMonthCount,
        ),
        averageMonthlyRevenueKrw: integer(
          product.purchaseStrategy?.history.averageMonthlyRevenueKrw,
        ),
        revenueQualificationLabel:
          text(product.purchaseStrategy?.history.qualificationLabel) || "0/12",
        risingStrength:
          product.purchaseStrategy?.history.risingStrength ?? "NONE",
        newProduct: product.purchaseStrategy?.newProduct === true,
        newProductProtectedUntil:
          product.purchaseStrategy?.protectedUntil ?? null,
        targetCoverageMonths: Number(
          product.purchaseStrategy?.automaticCoverageMonths ?? 0,
        ),
        manualHeroCoverageReview:
          product.purchaseStrategy?.manualCoverageReview.required === true,
        permanentlyDiscontinued:
          product.purchaseStrategy?.permanentlyDiscontinued === true,
        discontinuationReviewCandidate:
          product.purchaseStrategy?.discontinuationReviewCandidate === true,
        weightedClaimRate: Number(product.weightedClaimRate ?? 0),
        claimPenaltyPoints: integer(
          product.purchaseStrategy?.claimPenaltyPoints,
        ),
        averageSellingPriceKrw: integer(
          product.purchaseStrategy?.history.averageSellingPriceKrw ??
            product.averageSellingPriceKrw,
        ),
        highValueConsistentBonusPoints: integer(
          product.purchaseStrategy?.highValueConsistentBonusPoints,
        ),
        inventoryQuantity: inventory ? planningInventoryQuantity : 0,
        operatorStockBand,
        inventoryMode: mode,
        inventoryVerified: inventory?.inventoryVerified === true,
        inventoryVerification: text(inventory?.inventoryVerification) || "MISSING",
        inventoryRequiresReview: inventory?.inventoryRequiresReview === true,
        initialZeroUnverified: inventory?.initialZeroUnverified === true,
        inventoryBaselineKind: inventory?.inventoryBaselineKind ?? null,
        movementCount: integer(inventory?.movementCount),
        inboundMovementCount: integer(inventory?.inboundMovementCount),
        openCommitment,
        recentCycleReceivedQuantity,
        recentCycleReceivedAt: recentReceipt?.latestReceivedAt ?? null,
        recentReceiptCoverageApplied,
        hasConfirmedReceiptCost: inventory?.hasConfirmedReceiptCost === true,
        latestConfirmedReceiptAt: inventory?.latestConfirmedReceiptAt ?? null,
        latestConfirmedReceiptCostKrw: integer(inventory?.latestConfirmedReceiptCostKrw),
        purchaseCostEvidenceCount: integer(inventory?.purchaseCostEvidenceCount),
        hasVerifiedPurchaseCost: inventory?.hasVerifiedPurchaseCost === true,
        verifiedPurchaseCostReady: purchaseCostReadyForExecution(inventory, now),
        purchaseCostTrustSource: purchaseCostEvidenceSource(inventory),
        verifiedPurchaseUnitCostKrw: usesCanonicalPurchaseCostContract(inventory)
          ? integer(inventory?.verifiedPurchaseUnitCostKrw)
          : integer(inventory?.latestConfirmedReceiptCostKrw),
        verifiedPurchaseCostAt: purchaseCostEvidenceAt(inventory),
        purchaseProtectedCostKrw: usesCanonicalPurchaseCostContract(inventory)
          ? integer(inventory?.purchaseProtectedCostKrw)
          : integer(inventory?.protectedCostKrw),
        protectedCostKrw: integer(inventory?.protectedCostKrw),
        inventoryCalculationUsable,
        executionInventoryEligible,
        advisoryOnly,
        action,
        operationallyReady:
          operationallyReady &&
          purchaseCostReadyForExecution(inventory, now) &&
          effectivePurchaseUnitCostKrw(inventory, now) > 0,
      };
    })
    .sort(
      (left, right) =>
        Number(right.purchaseStatus === "발주 추천") -
          Number(left.purchaseStatus === "발주 추천") ||
        Number(left.operationallyReady) - Number(right.operationallyReady) ||
        comparePurchaseStrategyPriority(left, right) ||
        right.expectedCost - left.expectedCost ||
        left.barcode.localeCompare(right.barcode),
    );

  const purchaseRows = rows.filter((row) => row.purchaseStatus === "발주 추천");
  const readyRows = purchaseRows.filter((row) => row.operationallyReady);
  const totalExpectedSpend = purchaseRows.reduce(
    (sum, row) => sum + row.expectedCost,
    0,
  );
  const operationallyReadyExpectedSpend = readyRows.reduce(
    (sum, row) => sum + row.expectedCost,
    0,
  );
  const blockedExpectedSpend = Math.max(
    0,
    totalExpectedSpend - operationallyReadyExpectedSpend,
  );
  const omissionReviewRows = buildPurchaseCandidateOmissionReview({
    planningProducts: planning.products,
    priorityRows: rows,
    inventoryByBarcode: inventoryIndex,
    sourceMetadataByBarcode: purchaseMetadata.byBarcode,
    sourceMetadataAvailable: purchaseMetadata.error === null,
    strategyAsOf: purchaseShadow.analysisAsOf ?? purchaseShadow.generatedAt,
    monthlyRevenueThresholdKrw: purchaseStrategyMonthlyRevenueThreshold(
      purchaseShadow.purchaseStrategyPolicySnapshot,
    ),
  });
  const omissionBlockingCount = omissionReviewRows.filter(
    (row) => row.severity === "BLOCKING",
  ).length;
  const omissionPreparationCount =
    omissionReviewRows.length - omissionBlockingCount;
  const omissionBlockerKeys = [
    ...(purchaseMetadata.error
      ? ["purchase-candidate-omission-metadata-unavailable"]
      : []),
    ...(omissionBlockingCount > 0
      ? ["purchase-candidate-omission-review-required"]
      : []),
  ];
  const structuralReady =
    purchaseShadow.shadowReady &&
    !recentReceipts.error &&
    !purchaseMetadata.error &&
    purchaseProducts.length === inventoryReadiness.summary.managedActiveSkuCount &&
    rows.every(
      (row) => inventoryIndex.has(row.barcode) && planningIndex.has(row.barcode),
    );

  return {
    generatedAt: new Date().toISOString(),
    state: structuralReady ? "READY" : "BLOCKED",
    message: structuralReady
      ? "PROVISIONAL 재고는 발주수량을 미리 계산하는 advisory 입력으로 사용할 수 있지만 실제 발주 Draft 실행가능 상태로 승격하지 않습니다. SOLD_OUT_RESET 또는 다른 신뢰 가능한 기준점으로 VERIFIED가 되거나, 별도 PROVISIONAL 의사결정 증거 게이트를 통과한 뒤에만 실행 경로를 열 수 있습니다. 재고실사는 필수조건이 아닙니다."
      : omissionBlockingCount > 0
        ? `판매 이력이 있는 활성 상품 ${omissionBlockingCount}종이 발주후보 계산에서 빠졌거나 재고 근거와 충돌합니다. 누락 검토가 끝날 때까지 발주 수량을 확정하지 않습니다.`
        : purchaseMetadata.error
          ? "발주 누락 검토에 필요한 1688 링크·옵션·샵플링 재고 근거를 읽지 못해 발주 수량을 확정하지 않습니다."
          : "Canonical 발주 shadow·Product Master 재고원장·planning 연결이 완전하지 않아 발주 수량을 확정하지 않습니다.",
    purchaseShadowReady: purchaseShadow.shadowReady,
    managedActiveSkuCount: inventoryReadiness.summary.managedActiveSkuCount,
    purchaseRecommendationCount: purchaseRows.length,
    operationallyReadyPurchaseCount: readyRows.length,
    blockedPurchaseRecommendationCount: purchaseRows.length - readyRows.length,
    provisionalPurchaseCount: purchaseRows.filter(
      (row) => row.inventoryMode === "PROVISIONAL",
    ).length,
    provisionalExecutionBlockedCount: purchaseRows.filter(
      (row) =>
        row.inventoryMode === "PROVISIONAL" &&
        row.action === "PROVISIONAL_DECISION_EVIDENCE_REQUIRED",
    ).length,
    verifiedPurchaseCount: purchaseRows.filter(
      (row) => row.inventoryMode === "VERIFIED",
    ).length,
    reviewInventoryCount: rows.filter(
      (row) => row.inventoryMode === "REVIEW" || row.inventoryMode === "MISSING",
    ).length,
    operatorEstimateCount,
    totalExpectedSpend,
    operationallyReadyExpectedSpend,
    blockedExpectedSpend,
    omissionReviewCount: omissionReviewRows.length,
    omissionBlockingCount,
    omissionPreparationCount,
    omissionAuditError: purchaseMetadata.error,
    omissionReviewRows,
    stocktakeRequiredCount: 0,
    writesEnabled: false,
    source: {
      analysisAsOf: purchaseShadow.analysisAsOf,
      planningContentFingerprint: planning.contentFingerprint,
      shadowPlanningContentFingerprint: purchaseShadow.planningContentFingerprint,
      canonicalContentFingerprint: purchaseShadow.canonicalContentFingerprint,
      reconciliationFingerprint: purchaseShadow.persistedReconciliationFingerprint,
      cycleMonth: purchaseShadow.purchaseCycleMonth,
      budgetMonth: purchaseShadow.purchaseBudgetMonth,
      budgetKrw: purchaseShadow.snapshot?.budget ?? null,
      inventoryGeneratedAt: inventoryReadiness.generatedAt,
      inventoryContentFingerprint: inventoryReadiness.contentFingerprint,
      grossBudgetKrw: Math.round(purchaseShadow.purchaseBudgetMonthRevenue / 2),
      paymentFeeMultiplier: DEFAULT_PAYMENT_FEE_MULTIPLIER,
      purchaseCostMultiplier: DEFAULT_PURCHASE_COST_MULTIPLIER,
      comparisonAvailable: purchaseShadow.legacyReference.comparison !== null,
      sameAnalysisAsOf: purchaseShadow.legacyReference.sameAnalysisAsOf,
      blockerKeys: [
        ...purchaseShadow.blockers.map((row) => row.key),
        ...omissionBlockerKeys,
      ],
      purchaseStrategyConfigVersion:
        purchaseShadow.purchaseStrategyConfigVersion,
      purchaseStrategyPolicySnapshot:
        purchaseShadow.purchaseStrategyPolicySnapshot,
    },
    rows,
  };
}
