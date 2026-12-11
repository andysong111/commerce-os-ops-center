import { readSeoPagesResult } from "@/lib/seoStoragePages";
import { receiptRotationPortfolio } from "@/lib/receiptSeoEnrollment";
import { readReceiptSeoReport } from "@/lib/receiptSeoStore";
import { NextRequest } from "next/server";
import {
  selectLatestSeoReadyProducts,
  summarizeSeoListingCanaryReadiness,
  summarizeSeoListingLifecycle,
  summarizeSeoRegistrationOutcomes,
  summarizeSeoVerifiedExposureProgress,
} from "@/lib/seoListingAutomationDashboard";
import {
  calculateSeoPortfolioCapacity,
  SEO_LISTING_COOLDOWN_DAYS,
  SEO_LISTING_EXPOSURE_DAYS,
  SEO_LISTING_MAX_ATTEMPTS,
  SEO_LISTING_RULE_VERSION,
  SEO_MARKET_CAPACITY_MAX_AGE_HOURS,
  seoMarketCapacityInput,
} from "@/lib/seoListingLifecyclePolicy";
import {
  planSeoDeliveryPreparation,
  planSeoScheduledPortfolioRun,
  SEO_REGISTRATION_FALLBACK_BATCH_LIMIT,
} from "@/lib/seoListingScheduledRun";
import {
  calculateSeoShoplingProductDbCapacity,
  SEO_SHOPLING_PRODUCT_DB_MAX_AGE_HOURS,
} from "@/lib/seoShoplingProductDbCapacity";
import { reconcileSeoListingLifecycleShadow } from "@/lib/seoListingLifecycleReconciliationServer";
import { reconcileSeoListingShoplingBCodeOnboarding } from "@/lib/seoListingShoplingBCodeOnboardingServer";
import {
  applySeoListingShoplingBCodeInternalCorrection,
  rollbackSeoListingShoplingBCodeInternalCorrection,
} from "@/lib/seoListingShoplingBCodeInternalCorrectionServer";
import { refreshSeoListingLifecycleShadowDaily } from "@/lib/seoListingLifecycleDailyRefreshServer";
import {
  excludeActiveSeoListingLifecycleIsolations,
  readActiveSeoListingLifecycleIsolations,
} from "@/lib/seoListingLifecycleIsolationServer";
import { listSeoRunJobs } from "@/lib/seoRunJobServer";
import { requireSeoTitleLedgerContext } from "@/lib/seoTitleLedgerServer";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

type UnknownRecord = Record<string, unknown>;
type StorageError = { message: string; code?: string } | null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_FINGERPRINT = /^sha256:[0-9a-f]{64}$/;
const MAX_AUDIT_DIAGNOSTIC_PRODUCTS = 20;

function text(value: unknown) {
  return String(value ?? "").trim();
}

function numberOrNull(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function reconciliationSummary(value: unknown) {
  const row =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as UnknownRecord)
      : {};
  return {
    generatedAt: row.generatedAt,
    source: row.source,
    productsExamined: row.productsExamined,
    productsSeeded: row.productsSeeded,
    productsSkippedExisting: row.productsSkippedExisting,
    productsNeedingReview: row.productsNeedingReview,
    liveRecordCount: row.liveRecordCount,
    protectedRecordCount: row.protectedRecordCount,
    reviewRecordCount: row.reviewRecordCount,
    insertedRecordCount: row.insertedRecordCount,
    insertedEventCount: row.insertedEventCount,
    internalWriteApplied: row.internalWriteApplied,
    shoplingReadback: row.shoplingReadback,
    legacyOnboarding:
      row.legacyOnboarding && typeof row.legacyOnboarding === "object"
        ? row.legacyOnboarding
        : null,
    productReviews: Array.isArray(row.productReviews)
      ? row.productReviews
      : [],
    externalMarketWrite: false,
  };
}

function shoplingBCodeOnboardingSummary(value: unknown) {
  const row =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as UnknownRecord)
      : {};
  return {
    generatedAt: row.generatedAt,
    source: row.source,
    scan: row.scan,
    auditPopulation: row.auditPopulation,
    isolationPersistence: row.isolationPersistence,
    auditDiagnostics: row.auditDiagnostics,
    auditReceipts: row.auditReceipts,
    isolationPlan: row.isolationPlan,
    marketLedgerRecoveryPlan: row.marketLedgerRecoveryPlan,
    internalCorrectionPlan: row.internalCorrectionPlan,
    productsExamined: row.productsExamined,
    productsMatchedCurrentShopling: row.productsMatchedCurrentShopling,
    productsUnmatchedCurrentShopling: row.productsUnmatchedCurrentShopling,
    productsPreparedForVerification: row.productsPreparedForVerification,
    productsSkippedExisting: row.productsSkippedExisting,
    integrityAudit: row.integrityAudit,
    productsAuditedExisting: row.productsAuditedExisting,
    productsPassingExistingAudit: row.productsPassingExistingAudit,
    productsFailingExistingAudit: row.productsFailingExistingAudit,
    productsNeedingReview: row.productsNeedingReview,
    currentCatalogGoodsKeyCount: row.currentCatalogGoodsKeyCount,
    deletedCatalogGoodsKeyCount: row.deletedCatalogGoodsKeyCount,
    unresolvedCatalogGoodsKeyCount: row.unresolvedCatalogGoodsKeyCount,
    liveRecordCount: row.liveRecordCount,
    protectedRecordCount: row.protectedRecordCount,
    reviewRecordCount: row.reviewRecordCount,
    insertedRecordCount: row.insertedRecordCount,
    insertedEventCount: row.insertedEventCount,
    internalWriteApplied: row.internalWriteApplied,
    productReviews: Array.isArray(row.productReviews)
      ? row.productReviews
      : [],
    externalMarketWrite: false,
  };
}

function dailyRefreshSummary(value: unknown) {
  const row =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as UnknownRecord)
      : {};
  return {
    generatedAt: row.generatedAt,
    source: row.source,
    productsExamined: row.productsExamined,
    recordsExamined: row.recordsExamined,
    refreshedRecordCount: row.refreshedRecordCount,
    updatedRecordCount: row.updatedRecordCount,
    protectedRecordCount: row.protectedRecordCount,
    reviewRecordCount: row.reviewRecordCount,
    verifiedDayEventCount: row.verifiedDayEventCount,
    shadowDueRecordCount: row.shadowDueRecordCount,
    insertedEventCount: row.insertedEventCount,
    insertedShadowActionCount: row.insertedShadowActionCount,
    internalWriteApplied: row.internalWriteApplied,
    shoplingReadback: row.shoplingReadback,
    externalMarketWrite: false,
  };
}

function missingLifecycleSchema(error: StorageError) {
  const message = text(error?.message).toLowerCase();
  const code = text(error?.code).toUpperCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    message.includes("could not find the table") ||
    message.includes("does not exist")
  );
}

function throwUnexpectedStorageError(label: string, error: StorageError) {
  if (!error || missingLifecycleSchema(error)) return;
  throw new Error(`${label}:${error.message}`);
}


export async function GET(request: NextRequest) {
  const authenticated = await requireSeoTitleLedgerContext(request);
  if (!authenticated.ok) return authenticated.response;
  const context = authenticated.value;
  const admin = await createSupabaseAdminClient();
  if (!admin) {
    return Response.json(
      {
        ok: false,
        code: "SUPABASE_ADMIN_NOT_CONFIGURED",
        message: "자동 물갈이 현황 저장소가 연결되지 않았습니다.",
      },
      { status: 503 },
    );
  }

  try {
    if(request.nextUrl.searchParams.get("view")==="receipt-rounds") {
      const page=Number(request.nextUrl.searchParams.get("page") || 0);
      if(!Number.isSafeInteger(page) || page<0) return Response.json({ok:false},{status:400});
      return Response.json({ok:true,...await receiptRotationPortfolio(admin,context.identity.userId,page)}, {headers:{"cache-control":"no-store"}});
    }
    const [
      jobs,
      jobHistory,
      policyResult,
      capacityResult,
      shoplingProductDbResult,
      lifecycleResult,
      dailyTaskResult,
      canaryActionResult,
      productLaunchResult,
    ] = await Promise.all([
        listSeoRunJobs(context, { includeArchived: false, limit: 1000 }),
        listSeoRunJobs(context, { includeArchived: true, limit: 1000 }),
        admin
          .from("seo_listing_rotation_policies")
          .select("owner_id,mode,enabled,exposure_days,cooldown_days,max_attempts,timezone,updated_at")
          .eq("owner_id", context.identity.userId)
          .maybeSingle(),
        admin
          .from("seo_market_account_capacities")
          .select(
            "snapshot_id,market_account_key,market_code,market_name,account_label,maximum_listing_count,active_listing_count,in_flight_count,safety_buffer,required_for_auto_batch,observation_status,observed_at,source,updated_at",
          )
          .eq("owner_id", context.identity.userId)
          .order("market_name")
          .limit(100),
        admin
          .from("seo_shopling_product_db_capacities")
          .select(
            "owner_id,snapshot_id,maximum_product_code_count,used_product_code_count,observation_status,observed_at,source,updated_at",
          )
          .eq("owner_id", context.identity.userId)
          .maybeSingle(),
        readSeoPagesResult(
          () => admin.from("seo_listing_lifecycle_records")
          .select(
            "id,market_account_key,launch_item_id,model_number,product_name,state,attempt_count,current_run_id,goods_key,live_started_at,last_verified_live_at,sales_count_during_attempt,next_eligible_at,exposure_verified,requires_review,review_reason,evidence,evaluated_at,updated_at",
          )
          .eq("owner_id", context.identity.userId),
          "id",
        ),
        admin
          .from("ops_dispatch_tasks")
          .select(
            "task_key,enabled,next_run_at,last_status,last_started_at,last_finished_at,last_error,consecutive_failures,updated_at",
          )
          .eq("task_key", "seo-listing-lifecycle-shadow-refresh")
          .maybeSingle(),
        admin
          .from("seo_listing_rotation_actions")
          .select(
            "id,lifecycle_record_id,market_account_key,launch_item_id,run_id,goods_key,action_type,status,shadow_mode,dedupe_key,scheduled_for,claimed_at,executed_at,readback_verified_at,evidence",
          )
          .eq("owner_id", context.identity.userId)
          .order("scheduled_for", { ascending: true })
          .limit(3000),
        admin
          .from("product_launch_items")
          .select(
            "item_id,model_number,product_name,barcode,option_barcodes,readiness_ready,shopling_upload_status,market_registration_status,archived_at,summary_payload,updated_at",
          )
          .eq("owner_id", context.identity.userId)
          .is("archived_at", null)
          .order("updated_at", { ascending: true })
          .limit(1000),
      ]);

    throwUnexpectedStorageError("SEO_LISTING_POLICY_READ_FAILED", policyResult.error);
    throwUnexpectedStorageError("SEO_MARKET_CAPACITY_READ_FAILED", capacityResult.error);
    throwUnexpectedStorageError(
      "SEO_SHOPLING_PRODUCT_DB_CAPACITY_READ_FAILED",
      shoplingProductDbResult.error,
    );
    throwUnexpectedStorageError("SEO_LISTING_LIFECYCLE_READ_FAILED", lifecycleResult.error);
    throwUnexpectedStorageError(
      "SEO_LISTING_CANARY_ACTION_READ_FAILED",
      canaryActionResult.error,
    );
    throwUnexpectedStorageError(
      "PRODUCT_LAUNCH_SEO_PREPARATION_READ_FAILED",
      productLaunchResult.error,
    );

    const schemaReady = ![
      policyResult.error,
      capacityResult.error,
      shoplingProductDbResult.error,
      lifecycleResult.error,
      canaryActionResult.error,
      productLaunchResult.error,
    ].some(missingLifecycleSchema);
    const policyRow =
      policyResult.data && typeof policyResult.data === "object"
        ? (policyResult.data as UnknownRecord)
        : null;
    const capacityRows = Array.isArray(capacityResult.data)
      ? (capacityResult.data as UnknownRecord[])
      : [];
    const shoplingProductDbRow =
      shoplingProductDbResult.data &&
      typeof shoplingProductDbResult.data === "object"
        ? (shoplingProductDbResult.data as UnknownRecord)
        : null;
    const storedLifecycleRows = Array.isArray(lifecycleResult.data)
      ? (lifecycleResult.data as UnknownRecord[])
      : [];
    const activeIsolations = await readActiveSeoListingLifecycleIsolations(
      admin,
      context.identity.userId,
    );
    const lifecycleRows = excludeActiveSeoListingLifecycleIsolations(
      storedLifecycleRows,
      activeIsolations.launchItemIds,
    );
    const dailyTaskRow =
      dailyTaskResult.data && typeof dailyTaskResult.data === "object"
        ? (dailyTaskResult.data as UnknownRecord)
        : null;
    const canaryActionRows = Array.isArray(canaryActionResult.data)
      ? (canaryActionResult.data as UnknownRecord[])
      : [];
    const productLaunchRows = Array.isArray(productLaunchResult.data)
      ? (productLaunchResult.data as UnknownRecord[])
      : [];
    const readyProducts = selectLatestSeoReadyProducts(
      jobs.filter(
        (job) =>
          !activeIsolations.launchItemIds.has(text(job.launch_item_id)),
      ),
    );
    const capacity = calculateSeoPortfolioCapacity(
      capacityRows.map(seoMarketCapacityInput),
      new Date(),
    );
    const shoplingProductDb = calculateSeoShoplingProductDbCapacity(
      shoplingProductDbRow,
      new Date(),
    );
    const lifecycle = summarizeSeoListingLifecycle(lifecycleRows);
    const exposureProgress =
      summarizeSeoVerifiedExposureProgress(lifecycleRows);
    const canaryReadiness = summarizeSeoListingCanaryReadiness(
      lifecycleRows,
      canaryActionRows,
      {
        exposureDays: SEO_LISTING_EXPOSURE_DAYS,
        requiredMarketListingCount: 6,
        readbackMaxAgeHours: 24,
      },
    );
    const registration = summarizeSeoRegistrationOutcomes(jobs);
    const dailyTaskFailures = numberOrNull(
      dailyTaskRow?.consecutive_failures,
    );
    const dailyTaskLastError = text(dailyTaskRow?.last_error);
    const dailyTaskLastStatus = text(dailyTaskRow?.last_status) || "unknown";
    const dailyTaskEnabled = dailyTaskRow?.enabled === true;
    const dailyTaskHealthy =
      dailyTaskEnabled &&
      (dailyTaskFailures ?? 0) === 0 &&
      dailyTaskLastStatus !== "failure" &&
      !dailyTaskLastError;
    const policyMatchesCode =
      !policyRow ||
      (numberOrNull(policyRow.exposure_days) === SEO_LISTING_EXPOSURE_DAYS &&
        numberOrNull(policyRow.cooldown_days) === SEO_LISTING_COOLDOWN_DAYS &&
        numberOrNull(policyRow.max_attempts) === SEO_LISTING_MAX_ATTEMPTS);
    const systemBlocked = !schemaReady || !policyMatchesCode;
    const receipts = await readReceiptSeoReport(context);
    const covered = new Set(receipts.coveredItemIds);
    const receiptProducts = [...new Map(receipts.rows.filter(r => r.itemId).map(r => [r.itemId,r])).values()];
    const receiptReady = systemBlocked ? [] : receiptProducts.filter(r => r.state === "READY");
    const receiptNew = systemBlocked ? [] : receiptProducts.filter(r => r.state === "NEW");
    const receiptResume = systemBlocked ? [] : receiptProducts.filter(r => r.state === "RESUME");
    const receiptSlots = receiptReady.length + receiptResume.length;
    const scheduledPlan = planSeoScheduledPortfolioRun({
      readyProducts: readyProducts.filter(p => !covered.has(p.launchItemId)),
      lifecycleRows,
      safeBatchCount: Math.max(0, capacity.safeBatchCount - receiptSlots),
      capacityBlocked: systemBlocked || capacity.blocked,
      allowBoundedRegistrationWithoutCapacity:
        !systemBlocked && capacity.blocked,
      fallbackBatchCount: SEO_REGISTRATION_FALLBACK_BATCH_LIMIT,
      shoplingProductDbSafeNewProductCount:
        Math.max(0, shoplingProductDb.safeNewProductCount - receiptReady.length),
      shoplingProductDbBlocked: shoplingProductDb.blocked,
      shoplingProductDbReasonCode: shoplingProductDb.reasonCode,
      now: new Date(),
    });
    const scheduledBatchLimit = scheduledPlan.capacityFallbackActive
      ? Math.min(
          SEO_REGISTRATION_FALLBACK_BATCH_LIMIT,
          shoplingProductDb.safeNewProductCount,
        )
      : Math.min(
          capacity.safeBatchCount,
          shoplingProductDb.safeNewProductCount,
        );
    const deliveryPreparation = planSeoDeliveryPreparation({
      productLaunchRows: productLaunchRows.filter(r => !covered.has(text(r.item_id))),
      jobHistoryRows: jobHistory as unknown as UnknownRecord[],
      lifecycleRows: storedLifecycleRows,
      isolatedLaunchItemIds: activeIsolations.launchItemIds,
      scheduledBatchLimit,
      scheduledRegistrationCount: scheduledPlan.selectedProducts.length + receiptSlots,
      systemBlocked: !schemaReady || !policyMatchesCode,
    });
    const receiptCandidates = receiptNew.map(r => ({launchItemId:r.itemId,modelNumber:r.model,productName:r.model,runId:r.runId,dispatchToday:false}));
    const scheduledIds = [...scheduledPlan.selectedProducts.map(p => p.runId), ...receiptReady.map(r => r.runId)];
    const warnings = [
      "SHADOW_ONLY_NO_MARKET_WRITE",
      ...(!schemaReady ? ["LIFECYCLE_SCHEMA_NOT_APPLIED"] : []),
      ...(!policyRow ? ["POLICY_ROW_NOT_CREATED"] : []),
      ...(!policyMatchesCode ? ["POLICY_VERSION_MISMATCH"] : []),
      ...(dailyTaskResult.error
        ? ["DAILY_SHADOW_REFRESH_STATUS_UNAVAILABLE"]
        : []),
      ...(!dailyTaskResult.error && !dailyTaskRow
        ? ["DAILY_SHADOW_REFRESH_TASK_MISSING"]
        : []),
      ...(dailyTaskRow && !dailyTaskEnabled
        ? ["DAILY_SHADOW_REFRESH_TASK_DISABLED"]
        : []),
      ...(dailyTaskRow && !dailyTaskHealthy
        ? ["DAILY_SHADOW_REFRESH_LAST_RUN_FAILED"]
        : []),
      ...(canaryReadiness.blockedProductCount > 0
        ? ["CANARY_CANDIDATE_EVIDENCE_INCOMPLETE"]
        : []),
      ...(scheduledPlan.capacityFallbackActive
        ? ["REGISTRATION_ONLY_FALLBACK_ACTIVE"]
        : []),
      ...(shoplingProductDb.blocked ? [shoplingProductDb.reasonCode] : []),
      ...(deliveryPreparation.blocked
        ? [deliveryPreparation.reasonCode]
        : []),
      ...capacity.reasonCodes,
    ];

    return Response.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      schemaReady,
      isolationPersistence: {
        schemaAvailable: activeIsolations.schemaAvailable,
        activeProductCount: activeIsolations.launchItemIds.size,
      },
      mode: "shadow",
      autoExecutionEnabled: false,
      policy: {
        exposureDays: SEO_LISTING_EXPOSURE_DAYS,
        cooldownDays: SEO_LISTING_COOLDOWN_DAYS,
        maxAttempts: SEO_LISTING_MAX_ATTEMPTS,
        capacityMaxAgeHours: SEO_MARKET_CAPACITY_MAX_AGE_HOURS,
        shoplingProductDbMaxAgeHours:
          SEO_SHOPLING_PRODUCT_DB_MAX_AGE_HOURS,
        ruleVersion: SEO_LISTING_RULE_VERSION,
      },
      summary: {
        materialReadyProductCount:
          deliveryPreparation.materialReadyProductCount + receiptNew.length,
        deliveryPreparationCandidateCount:
          deliveryPreparation.preparationCandidateCount + receiptNew.length,
        deliveryPreparationPlannedCount:
          deliveryPreparation.plannedPreparationCount + receiptNew.length,
        deliveryPreparationBacklogCount:
          deliveryPreparation.backlogPreparationCount + receiptNew.length,
        deliveryPreparationDispatchCount:
          deliveryPreparation.dispatchPreparationCount,
        deliveryPreparationInventoryCount:
          deliveryPreparation.currentPreparationInventoryCount,
        deliveryPreparationTargetCount:
          deliveryPreparation.queueTargetCount,
        dailyDispatchCount: deliveryPreparation.dailyDispatchCount,
        seoReadyProductCount: readyProducts.length,
        shadowRegistrationCount: scheduledIds.length + receiptResume.length,
        scheduledRegistrationCount: scheduledIds.length + receiptResume.length,
        receiptBarcodeCount: receipts.rows.length,
        receiptHeldBarcodeCount: receipts.rows.filter(r => r.state === "HOLD").length,
        eligibleRegistrationCount: scheduledPlan.eligibleRegistrationCount + receiptSlots,
        excludedByLifecycleCount: scheduledPlan.excludedByLifecycleCount,
        limitedByCapacityCount: scheduledPlan.limitedByCapacityCount,
        soldOutDeleteDueCount: scheduledPlan.soldOutDeleteDueCount,
        relistDueCount: scheduledPlan.relistDueCount,
        relistFreshCodeReadyCount: scheduledPlan.relistFreshCodeReadyCount,
        relistFreshCodeSelectedCount:
          scheduledPlan.relistFreshCodeSelectedCount,
        relistFreshCodeBlockedCount:
          scheduledPlan.relistFreshCodeBlockedCount,
        protectedProductCount: scheduledPlan.protectedProductCount,
        cooldownProductCount: scheduledPlan.cooldownProductCount,
        reviewProductCount: scheduledPlan.reviewProductCount,
        capacityFallbackActive: scheduledPlan.capacityFallbackActive,
        scheduledBatchLimit,
        registeredProductCount: registration.registeredProductCount,
        registrationFailedProductCount:
          registration.registrationFailedProductCount,
        processingProductCount: registration.processingProductCount,
        verifiedSalesCount: lifecycle.verifiedSalesCount,
        safeBatchCount: capacity.safeBatchCount,
        marketCount: capacity.markets.length,
        blockedMarketCount: capacity.markets.filter((market) => market.blocked)
          .length,
        lifecycle: lifecycle.counts,
        requiresReviewCount: lifecycle.requiresReviewCount,
        legacyManagedProductCount: lifecycle.legacyManagedProductCount,
        legacyReviewProductCount: lifecycle.legacyReviewProductCount,
      },
      operations: {
        dailyRefresh: {
          enabled: dailyTaskEnabled,
          healthy: dailyTaskHealthy,
          lastStatus: dailyTaskLastStatus,
          nextRunAt: text(dailyTaskRow?.next_run_at) || null,
          lastStartedAt: text(dailyTaskRow?.last_started_at) || null,
          lastFinishedAt: text(dailyTaskRow?.last_finished_at) || null,
          consecutiveFailures: dailyTaskFailures ?? 0,
          externalMarketWrite: false,
        },
        exposureProgress,
        canaryReadiness,
      },
      markets: capacity.markets,
      shoplingProductDb,
      readyProducts: readyProducts.slice(0, 30),
      scheduledRun: {
        executable: scheduledIds.length + receiptNew.length + receiptResume.length > 0,
        reasonCode: scheduledPlan.reasonCode,
        runIds: scheduledIds,
        receiptResumeRunIds: receiptResume.map(r => r.runId),
        receiptItemIds: [...covered],
        products: scheduledPlan.selectedProducts,
        deliveryPreparation: {
          reasonCode: deliveryPreparation.reasonCode,
          materialReadyProductCount:
            deliveryPreparation.materialReadyProductCount + receiptNew.length,
          candidateCount: deliveryPreparation.preparationCandidateCount + receiptNew.length,
          queueTargetCount: deliveryPreparation.queueTargetCount,
          currentInventoryCount:
            deliveryPreparation.currentPreparationInventoryCount,
          plannedCount: deliveryPreparation.plannedPreparationCount + receiptNew.length,
          dispatchTodayCount:
            deliveryPreparation.dispatchPreparationCount,
          backlogOnlyCount: deliveryPreparation.backlogPreparationCount + receiptNew.length,
          candidates: [...receiptCandidates, ...deliveryPreparation.candidates],
        },
        cadenceLabel: "재고 동기화가 끝난 뒤 하루 1회",
        capacityMode: scheduledPlan.capacityFallbackActive
          ? "bounded_registration_only"
          : shoplingProductDb.blocked
            ? "shopling_product_db_blocked"
            : "verified_market_capacity",
        externalDeleteEnabled: false,
      },
      warnings: [...new Set(warnings)],
    });
  } catch (error) {
    return Response.json(
      {
        ok: false,
        code: "SEO_LISTING_LIFECYCLE_DASHBOARD_FAILED",
        message:
          error instanceof Error
            ? error.message
            : "자동 물갈이 현황을 불러오지 못했습니다.",
      },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const bodyRecord =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as UnknownRecord)
      : {};
  const action = text(bodyRecord.action);
  if (
    ![
      "prepare_scheduled_run",
      "preview_shadow_reconciliation",
      "apply_shadow_reconciliation",
      "preview_shopling_bcode_onboarding",
      "apply_shopling_bcode_onboarding",
      "preview_shopling_bcode_integrity_audit",
      "apply_shopling_bcode_internal_correction",
      "rollback_shopling_bcode_internal_correction",
      "refresh_shadow_daily",
    ].includes(action)
  ) {
    return Response.json(
      {
        ok: false,
        code: "SEO_LIFECYCLE_ACTION_INVALID",
        message: "지원하지 않는 자동운영 요청입니다.",
      },
      { status: 400 },
    );
  }
  const rawDiagnosticLaunchItemIds = bodyRecord.diagnosticLaunchItemIds;
  const diagnosticLaunchItemIds = Array.isArray(rawDiagnosticLaunchItemIds)
    ? [...new Set(rawDiagnosticLaunchItemIds.map(text))]
    : [];
  if (
    action === "preview_shopling_bcode_integrity_audit" &&
    rawDiagnosticLaunchItemIds !== undefined &&
    (!Array.isArray(rawDiagnosticLaunchItemIds) ||
      diagnosticLaunchItemIds.length > MAX_AUDIT_DIAGNOSTIC_PRODUCTS ||
      diagnosticLaunchItemIds.some((value) => !UUID.test(value)))
  ) {
    return Response.json(
      {
        ok: false,
        code: "SEO_SHOPLING_BCODE_DIAGNOSTIC_IDS_INVALID",
        message: "진단 상품 ID는 UUID 배열로 최대 20개까지 요청할 수 있습니다.",
      },
      { status: 400 },
    );
  }
  const approvedPlanFingerprint = text(bodyRecord.approvedPlanFingerprint);
  const correctionAction =
    action === "apply_shopling_bcode_internal_correction" ||
    action === "rollback_shopling_bcode_internal_correction";
  if (
    correctionAction &&
    (!SHA256_FINGERPRINT.test(approvedPlanFingerprint) ||
      bodyRecord.confirmation !==
        (action === "apply_shopling_bcode_internal_correction"
          ? "APPLY_INTERNAL_CORRECTION"
          : "ROLLBACK_INTERNAL_CORRECTION"))
  ) {
    return Response.json(
      {
        ok: false,
        code: "SEO_BCODE_INTERNAL_CORRECTION_APPROVAL_INVALID",
        message: "승인된 계획 지문과 정확한 내부 교정 확인값이 필요합니다.",
        externalMarketWrite: false,
      },
      { status: 400 },
    );
  }

  if (correctionAction) {
    const authenticated = await requireSeoTitleLedgerContext(request);
    if (!authenticated.ok) return authenticated.response;
    try {
      if (action === "rollback_shopling_bcode_internal_correction") {
        const rollback =
          await rollbackSeoListingShoplingBCodeInternalCorrection({
            ownerId: authenticated.value.identity.userId,
            approvedPlanFingerprint,
          });
        return Response.json({ ok: true, rollback });
      }
      const audit = await reconcileSeoListingShoplingBCodeOnboarding(
        authenticated.value,
        { auditExisting: true },
      );
      const correction =
        await applySeoListingShoplingBCodeInternalCorrection({
          ownerId: authenticated.value.identity.userId,
          approvedPlanFingerprint,
          currentPlan: audit.internalCorrectionPlan,
        });
      return Response.json({
        ok: true,
        audit: shoplingBCodeOnboardingSummary(audit),
        correction,
      });
    } catch (error) {
      return Response.json(
        {
          ok: false,
          code: "SEO_BCODE_INTERNAL_CORRECTION_FAILED",
          message:
            error instanceof Error
              ? error.message
              : "내부 물갈이 교정에 실패했습니다.",
          externalMarketWrite: false,
        },
        { status: 500 },
      );
    }
  }

  if (action === "refresh_shadow_daily") {
    const authenticated = await requireSeoTitleLedgerContext(request);
    if (!authenticated.ok) return authenticated.response;
    try {
      const refresh = await refreshSeoListingLifecycleShadowDaily(
        authenticated.value.identity.userId,
        { apply: true },
      );
      return Response.json({
        ok: true,
        refresh: dailyRefreshSummary(refresh),
        externalMarketWrite: false,
      });
    } catch (error) {
      return Response.json(
        {
          ok: false,
          code: "SEO_LIFECYCLE_DAILY_REFRESH_FAILED",
          message:
            error instanceof Error
              ? error.message
              : "자동 물갈이 일일 근거 확인에 실패했습니다.",
          externalMarketWrite: false,
        },
        { status: 500 },
      );
    }
  }

  if (
    action === "preview_shopling_bcode_onboarding" ||
    action === "apply_shopling_bcode_onboarding" ||
    action === "preview_shopling_bcode_integrity_audit"
  ) {
    const authenticated = await requireSeoTitleLedgerContext(request);
    if (!authenticated.ok) return authenticated.response;
    try {
      const onboarding = await reconcileSeoListingShoplingBCodeOnboarding(
        authenticated.value,
        {
          apply: action === "apply_shopling_bcode_onboarding",
          auditExisting:
            action === "preview_shopling_bcode_integrity_audit",
          diagnosticLaunchItemIds,
        },
      );
      return Response.json({
        ok: true,
        onboarding: shoplingBCodeOnboardingSummary(onboarding),
      });
    } catch (error) {
      return Response.json(
        {
          ok: false,
          code: "SEO_SHOPLING_BCODE_ONBOARDING_FAILED",
          message:
            error instanceof Error
              ? error.message
              : "샵플링 B코드 상품 대사에 실패했습니다.",
          externalMarketWrite: false,
        },
        { status: 500 },
      );
    }
  }

  if (
    action === "preview_shadow_reconciliation" ||
    action === "apply_shadow_reconciliation"
  ) {
    const authenticated = await requireSeoTitleLedgerContext(request);
    if (!authenticated.ok) return authenticated.response;
    try {
      const reconciliation = await reconcileSeoListingLifecycleShadow(
        authenticated.value,
        { apply: action === "apply_shadow_reconciliation" },
      );
      return Response.json({
        ok: true,
        reconciliation: reconciliationSummary(reconciliation),
      });
    } catch (error) {
      return Response.json(
        {
          ok: false,
          code: "SEO_LIFECYCLE_RECONCILIATION_FAILED",
          message:
            error instanceof Error
              ? error.message
              : "자동 물갈이 근거 대사에 실패했습니다.",
          externalMarketWrite: false,
        },
        { status: 500 },
      );
    }
  }

  const authenticated = await requireSeoTitleLedgerContext(request);
  if (!authenticated.ok) return authenticated.response;
  let reconciliation: UnknownRecord = {};
  let dailyRefresh: UnknownRecord = {};
  try {
    reconciliation = reconciliationSummary(
      await reconcileSeoListingLifecycleShadow(authenticated.value, {
        apply: true,
      }),
    );
  } catch (error) {
    reconciliation = {
      ok: false,
      code: "SEO_LIFECYCLE_RECONCILIATION_FAILED",
      message:
        error instanceof Error
          ? error.message
          : "자동 물갈이 내부표 갱신에 실패했습니다.",
      externalMarketWrite: false,
    };
  }
  try {
    dailyRefresh = dailyRefreshSummary(
      await refreshSeoListingLifecycleShadowDaily(
        authenticated.value.identity.userId,
        { apply: true },
      ),
    );
  } catch (error) {
    dailyRefresh = {
      ok: false,
      code: "SEO_LIFECYCLE_DAILY_PREPARATION_FAILED",
      message:
        error instanceof Error
          ? error.message
          : "자동 물갈이 일일 근거 확인에 실패했습니다.",
      externalMarketWrite: false,
    };
  }
  if (reconciliation.ok === false || dailyRefresh.ok === false) {
    return Response.json(
      {
        ok: false,
        code: "SEO_DAILY_ONE_CLICK_PREPARATION_FAILED",
        message:
          text(dailyRefresh.message) ||
          text(reconciliation.message) ||
          "오늘 자동운영의 최신 근거 확인에 실패해 외부 등록을 안전하게 중단했습니다.",
        reconciliation,
        dailyRefresh,
        externalMarketWrite: false,
      },
      { status: 503 },
    );
  }
  const dashboardResponse = await GET(request);
  const dashboard = (await dashboardResponse.json().catch(() => ({}))) as UnknownRecord;
  if (!dashboardResponse.ok || dashboard.ok !== true) {
    return Response.json(dashboard, { status: dashboardResponse.status });
  }
  const scheduledRun =
    dashboard.scheduledRun && typeof dashboard.scheduledRun === "object"
      ? (dashboard.scheduledRun as UnknownRecord)
      : {};
  const runIds = Array.isArray(scheduledRun.runIds)
    ? scheduledRun.runIds.map(text).filter(Boolean)
    : [];
  return Response.json({
    ok: true,
    preparedAt: dashboard.generatedAt,
    scheduledRun,
    summary: dashboard.summary,
    warnings: [
      ...(Array.isArray(dashboard.warnings) ? dashboard.warnings : []),
      ...(reconciliation.ok === false
        ? ["SHADOW_RECONCILIATION_FAILED"]
        : []),
      ...(dailyRefresh.ok === false
        ? ["DAILY_SHADOW_REFRESH_FAILED"]
        : []),
    ],
    reconciliation,
    dailyRefresh,
    externalMarketWrite: false,
    requiresBrowserHandoff: runIds.length > 0,
  });
}
