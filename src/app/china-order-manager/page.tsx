import Link from "next/link";
import { ForwarderInvoiceEntry } from "@/components/china-order-manager/ForwarderInvoiceEntry";
import { PhysicalReceiptConfirm } from "@/components/china-order-manager/PhysicalReceiptConfirm";
import { physicalReceiptFromObservation } from "@/lib/ondolpassPhysicalReceipt";
import { physicalReceiptRecorded } from "@/lib/ondolpassPhysicalReceiptStore";
import { readOrderReview } from "@/lib/purchaseOrderReviewStore";
import { loadForwarderInvoice } from "@/lib/internalChinaForwarderInvoice";
import { StockSyncHF15Bridge } from "@/components/china-order-manager/StockSyncHF15Bridge";
import { ReceiptSeoPanel } from "@/components/china-order-manager/ReceiptSeoPanel";
import { ReceiptRestockAlerts } from "@/components/china-order-manager/ReceiptRestockAlerts";
import { readInboundRecord, postedId } from "@/lib/confirmedInboundVoucherStore";
import { InboundVoucherEntry } from "@/components/china-order-manager/InboundVoucherEntry";
import { ManualReceiptPanel } from "@/components/china-order-manager/ManualReceiptPanel";
import { receiptCycleComplete } from "@/lib/receiptSeoCycle";
import { readReceiptSeoReport } from "@/lib/receiptSeoStore";
import { getProductLaunchAdminConfig, resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";
import { readManualRun } from "@/lib/receiptManualStore";
import type { ReactNode } from "react";
import { InternalChinaFundingClosePanel } from "@/components/china-order-manager/InternalChinaFundingClosePanel";
import { InternalChinaForwarderCostFallback } from "@/components/china-order-manager/InternalChinaForwarderCostFallback";
import { InternalChinaReceiptPanel } from "@/components/china-order-manager/InternalChinaReceiptPanel";
import { InternalChinaPaymentEvidencePanel } from "@/components/china-order-manager/InternalChinaPaymentEvidencePanel";
import { InternalChinaPurchaseDraftGuide } from "@/components/china-order-manager/InternalChinaPurchaseDraftGuide";
import { PurchaseRunStartButton } from "@/components/china-order-manager/PurchaseRunStartButton";
import { PageHeader } from "@/components/PageHeader";
import {
  loadChinaOrderLedger,
} from "@/lib/chinaOrderLedger";
import { loadFastPurchaseInternalDrafts } from "@/lib/fastPurchaseInternalDraft";
import {
  loadInternalChinaForwarderCostSummary,
  type InternalChinaForwarderCostSummary,
} from "@/lib/internalChinaForwarderCost";
import { loadRecentStoredInternalChinaForwarderCloses } from "@/lib/internalChinaForwarderStoredClose";
import {
  internalChinaFundingCloseMatchesForwarder,
  loadRecentInternalChinaFundingCloses,
} from "@/lib/internalChinaFundingClose";
import {
  loadInternalChinaMonthlyPurchaseSummary,
  loadRecentInternalChinaMonthlyPurchaseSummaries,
  selectInternalChinaPurchaseSummaryForDraft,
  type InternalChinaMonthlyPurchaseSummary,
} from "@/lib/internalChinaMonthlyPurchaseSummary";
import { seoulCalendarMonth } from "@/lib/monthlyPurchasePolicy";
import { loadMonthlyDraftDisplayMetadata } from "@/lib/monthlyPurchaseDraftDisplayMetadata";
import { summarizeMonthlyPurchaseProgress } from "@/lib/purchaseCycleMonthlyFlow";
import { loadVerifiedPurchaseCycleSpend } from "@/lib/purchaseCyclePreflightSpend";
import {
  buildPurchaseRunHistory,
  filterVisiblePurchaseRunHistory,
  selectPurchaseRun,
} from "@/lib/purchaseRunHistory";
import {
  loadInternalChinaFreightBarcodeCompletion,
  loadInternalChinaFreightBarcodeReceiptEvidence,
} from "@/lib/internalChinaFreightBarcodeCompletion";
import {
  buildInternalChinaReceiptWorkspaceLines,
  hasActualOrderForReceiptWorkspace,
  resolveInternalChinaReceiptOrderEvidence,
} from "@/lib/internalChinaReceiptWorkspace";
import { loadLatestInternalChinaOndolpassReceiptObservation } from "@/lib/internalChinaOndolpassReceiptObservation";
import { INTERNAL_CHINA_PAYMENT_FX } from "@/lib/internalChinaPaymentEvidence";
import styles from "./monthly-workspace.module.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 30;

const money = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const cny = new Intl.NumberFormat("ko-KR", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const SOURCE_SYSTEM = "fast-purchase-mvp";
const FORWARDER_TIMEOUT_MS = 4_500;
const METADATA_TIMEOUT_MS = 2_500;

type PageProps = {
  searchParams: Promise<{ run?: string | string[] }>;
};

type SelectedBudget = {
  accrualStartMonth: string;
  accrualEndMonth: string;
  accruedGrossBudgetKrw: number;
  accruedAblyOrderCount: number;
  accruedAblyShippingDeductionKrw: number;
  recordedSpendKrw: number;
  availableCashKrw: number;
  totalSpendingBudgetKrw: number;
  error: string | null;
};

type CostRow = {
  draftId: string;
  summary: InternalChinaForwarderCostSummary | null;
  warning: string;
};

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function total<T>(rows: T[], select: (row: T) => number) {
  return rows.reduce((sum, row) => sum + select(row), 0);
}

async function timebox<T>(task: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      task,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function loadBudget(cycleMonth: string): Promise<SelectedBudget> {
  try {
    const spend = await loadVerifiedPurchaseCycleSpend(cycleMonth);
    return {
      accrualStartMonth: spend.accrualStartMonth,
      accrualEndMonth: spend.accrualEndMonth,
      accruedGrossBudgetKrw: spend.accruedGrossBudgetKrw,
      accruedAblyOrderCount: spend.accruedAblyOrderCount,
      accruedAblyShippingDeductionKrw: spend.accruedAblyShippingDeductionKrw,
      recordedSpendKrw: spend.recordedSpendKrw,
      availableCashKrw: spend.availableCashKrw,
      totalSpendingBudgetKrw: spend.availableCashKrw,
      error: null,
    };
  } catch (error) {
    return {
      accrualStartMonth: "",
      accrualEndMonth: "",
      accruedGrossBudgetKrw: 0,
      accruedAblyOrderCount: 0,
      accruedAblyShippingDeductionKrw: 0,
      recordedSpendKrw: 0,
      availableCashKrw: 0,
      totalSpendingBudgetKrw: 0,
      error:
        error instanceof Error ? error.message : "PURCHASE_BUDGET_UNAVAILABLE",
    };
  }
}

function purchaseMap(values: InternalChinaMonthlyPurchaseSummary[]) {
  return new Map(values.map((row) => [row.cycleMonth, row] as const));
}

function statusLabel(value: string) {
  if (value === "RESERVED") return "주문초안";
  if (value === "EXPORTED") return "중국주문 전송";
  if (value === "ORDERED") return "실주문";
  if (value === "PARTIALLY_RECEIVED") return "부분입고";
  if (value === "RECEIVED") return "정상입고 완료";
  if (value === "CANCELLED") return "취소·해제";
  if (value === "FAILED") return "처리 실패";
  return value;
}

function statusTone(value: string) {
  if (value === "RECEIVED") {
    return "border-emerald-200 bg-emerald-50 text-emerald-800";
  }
  if (["RESERVED", "EXPORTED", "ORDERED", "PARTIALLY_RECEIVED"].includes(value)) {
    return "border-blue-200 bg-blue-50 text-blue-800";
  }
  if (value === "FAILED") return "border-rose-200 bg-rose-50 text-rose-800";
  return "border-slate-200 bg-slate-100 text-slate-700";
}

export default async function ChinaOrderManagerPage({
  searchParams,
}: PageProps) {
  const currentCycleMonth = seoulCalendarMonth(new Date());
  const requestedRun = firstParam((await searchParams).run);

  const [
    draftState,
    ledger,
    purchaseSummaries,
    forwarderCloses,
    fundingCloses,
  ] = await Promise.all([
    loadFastPurchaseInternalDrafts(),
    loadChinaOrderLedger(),
    loadRecentInternalChinaMonthlyPurchaseSummaries(24).catch(() => []),
    loadRecentStoredInternalChinaForwarderCloses(12).catch(() => []),
    loadRecentInternalChinaFundingCloses(24).catch(() => []),
  ]);

  const runHistory = buildPurchaseRunHistory(draftState.drafts);
  const visibleRuns = filterVisiblePurchaseRunHistory(runHistory);
  const selectedRun = selectPurchaseRun(visibleRuns, requestedRun);
  const selectedDraftId = selectedRun?.draftId ?? "";
  const selectedMonth = selectedRun?.cycleStartDate.slice(0, 7) || currentCycleMonth;
  const purchaseByMonth = purchaseMap(purchaseSummaries);
  const [
    budget,
    purchaseFallback,
    barcodeCompletionRead,
    ondolpassObservationRead,
  ] = await Promise.all([
    loadBudget(currentCycleMonth),
    purchaseByMonth.has(selectedMonth)
      ? Promise.resolve(null)
      : loadInternalChinaMonthlyPurchaseSummary(selectedMonth).catch(() => null),
    selectedDraftId
      ? loadInternalChinaFreightBarcodeCompletion(selectedDraftId)
          .then((value) => ({ value, error: null as string | null }))
          .catch((error: unknown) => ({
            value: null,
            error:
              error instanceof Error
                ? error.message
                : "FREIGHT_BARCODE_COMPLETION_READ_FAILED",
          }))
      : Promise.resolve({ value: null, error: null }),
    selectedDraftId
      ? loadLatestInternalChinaOndolpassReceiptObservation(selectedDraftId)
          .then((value) => ({ value, error: null as string | null }))
          .catch((error: unknown) => ({
            value: null,
            error:
              error instanceof Error
                ? error.message
                : "ONDOLPASS_RECEIPT_READ_FAILED",
          }))
      : Promise.resolve({ value: null, error: null }),
  ]);
  const monthlyPurchase = purchaseByMonth.get(selectedMonth) ?? purchaseFallback;
  const purchase = selectInternalChinaPurchaseSummaryForDraft(
    monthlyPurchase,
    selectedDraftId,
  );
  const barcodeCompletion = barcodeCompletionRead.value;
  const barcodeReceiptEvidence = barcodeCompletion
    ? await loadInternalChinaFreightBarcodeReceiptEvidence(barcodeCompletion).catch(
        () => null,
      )
    : null;
  const ondolpassObservation =
    ondolpassObservationRead.value &&
    barcodeReceiptEvidence &&
    ondolpassObservationRead.value.evidenceHash ===
      barcodeReceiptEvidence.evidenceHash
      ? ondolpassObservationRead.value
      : null;
  const ondolpassObservationSummary = ondolpassObservation
    ? {
        observedAt: ondolpassObservation.observedAt,
        snapshotHash: ondolpassObservation.snapshotHash,
        rowCount: ondolpassObservation.rowCount,
        receivedRowCount: ondolpassObservation.receivedRowCount,
        pendingRowCount: ondolpassObservation.pendingRowCount,
        disposedRowCount: ondolpassObservation.disposedRowCount,
        mismatchCount: ondolpassObservation.mismatchCount,
        expectedQuantity: ondolpassObservation.expectedQuantity,
        displayedQuantity: ondolpassObservation.displayedQuantity,
        observedReceivedQuantity:
          ondolpassObservation.observedReceivedQuantity,
        complete: ondolpassObservation.complete,
        issues: ondolpassObservation.issues,
      }
    : null;
  if (monthlyPurchase && !purchaseByMonth.has(selectedMonth)) {
    purchaseByMonth.set(selectedMonth, monthlyPurchase);
  }

  const selectedRows = ledger.commitments
    .filter(
      (row) =>
        row.sourceSystem === SOURCE_SYSTEM &&
        row.sourceRunId === selectedDraftId,
    )
    .sort((left, right) => {
      const active = Number(right.openQuantity > 0) - Number(left.openQuantity > 0);
      return active || Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    });
  const selectedDrafts = draftState.drafts.filter(
    (draft) => draft.draftId === selectedDraftId,
  );
  const {
    displayedOrderQuantity,
    displayedOrderLineCount,
  } = summarizeMonthlyPurchaseProgress(selectedRows, purchase);
  const hasOrder = Boolean(barcodeReceiptEvidence || purchase?.orderRecorded ||
    selectedRows.some(row => row.orderedQuantity > 0));
  const confirmedPurchase = purchase?.paymentEvidenceHash &&
    purchase.barcodeEvidenceHash === barcodeReceiptEvidence?.evidenceHash ? purchase : null;
  const barcodeOrderCount = new Set(barcodeReceiptEvidence?.lines.map(line => line.orderNo).filter(Boolean)).size;
  const barcodeGoodsEstimateCny = barcodeReceiptEvidence?.lines.every(line =>
    Number.isFinite(line.declaredUnitPriceCny) && line.declaredUnitPriceCny! > 0)
    ? barcodeReceiptEvidence.lines.reduce((sum, line) => sum + line.declaredUnitPriceCny! * line.quantity, 0)
    : null;
  const receiptOrderEvidence = resolveInternalChinaReceiptOrderEvidence({
    cycleMonth: selectedMonth,
    commitments: selectedRows,
    purchase,
    barcodeCompletion: barcodeReceiptEvidence,
  });
  const effectiveReceiptOrderLines = receiptOrderEvidence.lines;
  const [voucherStage,voucherPosted] = selectedDraftId ? await Promise.all([
    readInboundRecord("inbound-voucher-stage:" + selectedDraftId).catch(() => undefined),
    readInboundRecord(postedId(selectedDraftId)).catch(() => undefined),
  ]) : [null,null];
  const voucherDone = Boolean(voucherPosted && voucherStage && voucherPosted.hash === voucherStage.hash);
  const voucherVerified = voucherDone && Boolean(voucherPosted?.fingerprint);
  const orderedQuantity = voucherDone ? Number(voucherPosted!.ordered) : total(
    effectiveReceiptOrderLines,
    (row) => row.orderedQuantity,
  );
  const receivedQuantity = voucherDone ? Number(voucherPosted!.quantity) : total(
    effectiveReceiptOrderLines,
    (row) => row.receivedQuantity,
  );
  const inboundOpenQuantity = voucherDone ? 0 : total(
    effectiveReceiptOrderLines,
    (row) => row.openQuantity,
  );
  const actualOrderDisplayQuantity = receiptOrderEvidence.ok
    ? orderedQuantity
    : displayedOrderQuantity;
  const actualOrderDisplayLineCount = receiptOrderEvidence.ok
    ? barcodeReceiptEvidence?.itemCount ?? effectiveReceiptOrderLines.length
    : displayedOrderLineCount;
  const actualOrderBarcodes = new Set(
    effectiveReceiptOrderLines.map((row) => row.barcode),
  );
  const releasableRows = selectedRows.filter(
    (row) =>
      !hasOrder &&
      row.openQuantity > 0 &&
      row.orderedQuantity === 0 &&
      row.receivedQuantity === 0 &&
      !actualOrderBarcodes.has(row.barcode) &&
      (row.status === "RESERVED" || row.status === "EXPORTED"),
  );
  const releasableQuantity = total(releasableRows, (row) => row.openQuantity);

  const missingReceiptMetadataBarcodes = effectiveReceiptOrderLines
    .filter((line) => !line.modelNo || !line.modelName || !line.saleOption)
    .map((line) => line.barcode);
  const metadata: Awaited<
    ReturnType<typeof loadMonthlyDraftDisplayMetadata>
  > = missingReceiptMetadataBarcodes.length
    ? ((await timebox(
        loadMonthlyDraftDisplayMetadata(missingReceiptMetadataBarcodes),
        METADATA_TIMEOUT_MS,
      )) ?? {
        byBarcode: {},
        warnings: ["상품 표시정보 조회가 지연되어 B-code 중심으로 표시합니다."],
      })
    : { byBarcode: {}, warnings: [] };

  const hasReceiptWorkspace = hasActualOrderForReceiptWorkspace(
    receiptOrderEvidence,
  );
  const receiptWorkspaceLines = buildInternalChinaReceiptWorkspaceLines(
    effectiveReceiptOrderLines,
    selectedDrafts.flatMap((draft) => draft.lines),
    metadata.byBarcode,
    ondolpassObservation,
  );
  const costRows: CostRow[] = await Promise.all(
    selectedDrafts
      .filter(() => hasReceiptWorkspace && confirmedPurchase)
      .map(async (draft) => {
        const stored = forwarderCloses.find(
          (row) => row.draftId === draft.draftId,
        );
        try {
          const summary = await timebox(
            loadInternalChinaForwarderCostSummary(draft.draftId, selectedMonth),
            FORWARDER_TIMEOUT_MS,
          );
          const legacyRebased =
            Boolean(stored && summary?.actualCostKrw) &&
            (
              stored?.productPurchaseCostKrw !== summary?.productPurchaseCostKrw ||
              stored?.domesticChinaFreightKrw !== summary?.domesticChinaFreightKrw ||
              stored?.actualTotalOutflowKrw !== summary?.actualTotalOutflowKrw ||
              stored?.actualMultiplier !== summary?.actualMultiplier
            );
          return {
            draftId: draft.draftId,
            summary,
            warning: summary
              ? legacyRebased
                ? "과거 저장 원가를 현재 확정 1688 주문원장 기준으로 재계산해 표시합니다."
                : ""
              : "실시간 원가요약 조회가 4.5초를 넘었습니다.",
          };
        } catch (error) {
          return {
            draftId: draft.draftId,
            summary: null,
            warning:
              error instanceof Error
                ? error.message
                : "배송대행 비용 요약을 불러오지 못했습니다.",
          };
        }
      }),
  );

  const selectedForwarderCloses = forwarderCloses.filter(
    (row) => row.draftId === selectedDraftId,
  );
  const selectedFundingCloses = fundingCloses.filter(
    (row) => row.draftId === selectedDraftId,
  );
  const effectiveForwarderByDraft = new Map(
    costRows
      .filter((row) => row.summary?.actualCostKrw)
      .map((row) => [row.draftId, row.summary!] as const),
  );
  const selectedDraftIds = new Set(selectedDrafts.map((draft) => draft.draftId));
  const selectedEffectiveForwarderCloses = selectedForwarderCloses.flatMap((stored) => {
    const effective = effectiveForwarderByDraft.get(stored.draftId);
    if (effective) return [effective];
    // Old archived months may no longer have a reconstructable draft in memory.
    // For a currently loaded draft, never fall back to a possibly stale stored
    // subtotal; show the reconciliation warning instead of a wrong total.
    return selectedDraftIds.has(stored.draftId) && confirmedPurchase ? [] : [stored];
  });
  const forwarderCostKrw = total(
    selectedForwarderCloses,
    (row) => row.actualCostKrw ?? 0,
  );
  const actualOutflowKrw =
    selectedForwarderCloses.length > 0 &&
    selectedEffectiveForwarderCloses.length === selectedForwarderCloses.length
      ? total(
          selectedEffectiveForwarderCloses,
          (row) => row.actualTotalOutflowKrw ?? 0,
        )
      : 0;
  const budgetUsage =
    budget.accruedGrossBudgetKrw > 0
      ? Math.min(
          100,
          Math.round(
            (budget.recordedSpendKrw / budget.accruedGrossBudgetKrw) * 1_000,
          ) / 10,
        )
      : 0;
  const receiptDone = orderedQuantity > 0 && inboundOpenQuantity === 0;
  const orderReview = barcodeReceiptEvidence ? await readOrderReview(barcodeReceiptEvidence).catch(() => undefined) : null;
  const physical = !receiptDone && ondolpassObservation ? physicalReceiptFromObservation(ondolpassObservation) : null;
  const physicalSaved = physical ? await physicalReceiptRecorded(physical).catch(() => null) : false;
  const barcodeStageDone = Boolean(barcodeCompletion) || receiptDone;
  const forwarderDone = selectedForwarderCloses.length > 0;
  const invoiceScope = barcodeCompletion && barcodeCompletion.cycleMonth === selectedMonth && !forwarderDone
    ? barcodeCompletion : null;
  const invoiceRead = invoiceScope
    ? await loadForwarderInvoice(invoiceScope).then(invoice => ({ invoice, failed: false }))
        .catch(() => ({ invoice: null, failed: true }))
    : { invoice: null, failed: false };
  const invoiceAmount = invoiceScope ? invoiceRead.invoice?.amountKrw ?? null : undefined;
  const paymentEvidenceForEntry = !confirmedPurchase && !forwarderDone
    ? barcodeReceiptEvidence
    : null;
  const fundingDone = selectedFundingCloses.length > 0;
  const manual = selectedDraftId && receiptDone && (forwarderDone || voucherDone)
    ? await readManualRun(selectedDraftId,selectedMonth).catch(()=>null) : null;
  let transmissionConfirmed = false;
  if (manual?.done && selectedDraftId) {
    const identity = await resolveProductLaunchIdentity(new Request("http://localhost"), { requireSameOrigin: false });
    const config = getProductLaunchAdminConfig();
    if (config.ok && identity.ok) {
      const report = await readReceiptSeoReport({config:config.value,identity:identity.value}, selectedDraftId).catch(()=>null);
      transmissionConfirmed = !!report && receiptCycleComplete(report.rows, manual.codes, selectedDraftId);
    }
  }
  const currentFundingTarget = costRows.find(row=>row.draftId===selectedDraftId && (row.summary?.actualCostKrw ?? 0)>0)
    ?? (transmissionConfirmed && selectedEffectiveForwarderCloses[0] ? {draftId:selectedDraftId,summary:selectedEffectiveForwarderCloses[0]} : null);
  const currentFundingStored = selectedFundingCloses[0] ?? null;
  const actionNeeded =
    releasableQuantity > 0 ||
    (hasOrder && !barcodeStageDone) ||
    (Boolean(barcodeCompletion) && hasOrder && !receiptDone) ||
    (receiptDone && !forwarderDone && !voucherDone) ||
    (forwarderDone && !fundingDone);
  const warnings = [
    draftState.error,
    ledger.error,
    budget.error,
    barcodeCompletionRead.error,
    ondolpassObservationRead.error,
    ...metadata.warnings,
  ].filter((value): value is string => Boolean(value));

  return (
    <div className="space-y-5">
      <StockSyncHF15Bridge />
      <InternalChinaPurchaseDraftGuide />
      <PageHeader
        eyebrow="COMMERCE OS · PURCHASE RUN WORKSPACE"
        title="발주차시·입고 관리"
        description="필요할 때 발주차시를 시작하고 중국 주문초안 → 1688 주문 → 입고확정 순서로 처리합니다. 입고가 끝난 차시는 입고확정일별로 보관되며, 예산은 기존처럼 월별로 적립되고 실제 주문액만 차감됩니다."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link
              href="/fast-purchase-mvp"
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50"
            >
              빠른 발주안
            </Link>
            {selectedDrafts[0] ? (
              <Link
                href={`/china-order-manager/drafts/${encodeURIComponent(selectedDrafts[0].draftId)}`}
                prefetch={false}
                className="rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-black text-white hover:bg-blue-800"
              >
                중국 주문초안 · {selectedRun?.cycleStartDate ?? selectedDrafts[0].cycleStartDate}
              </Link>
            ) : null}
            <PurchaseRunStartButton />
          </div>
        }
      />

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="text-xs font-black tracking-[0.12em] text-blue-700">
              SELECTED PURCHASE RUN
            </span>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-black text-slate-950">
                {selectedRun
                  ? selectedRun.receiptConfirmedDate
                    ? `${selectedRun.receiptConfirmedDate} 입고확정`
                    : `${selectedRun.cycleStartDate} 발주시작`
                  : "발주차시 없음"}
              </h2>
              {selectedRun ? (
                <Badge tone={selectedRun.state === "RECEIVED" ? "emerald" : "amber"}>
                  {selectedRun.state === "DRAFT" && barcodeReceiptEvidence ? "입고대기" : selectedRun.stateLabel}
                </Badge>
              ) : null}
              {inboundOpenQuantity > 0 ? (
                <Badge tone="blue">입고 진행 중</Badge>
              ) : receiptDone ? (
                <Badge tone="emerald">추적 품목 입고 완료</Badge>
              ) : null}
              {forwarderDone ? <Badge tone="emerald">실제 비용 저장</Badge> : null}
              {barcodeCompletion ? <Badge tone="emerald">바코드 업무 완료</Badge> : null}
              {fundingDone ? <Badge tone="emerald">자금 마감</Badge> : null}
            </div>
          </div>
          <div className="flex max-w-full flex-col items-end gap-2">
            <nav
              className="flex max-w-full gap-2 overflow-x-auto pb-1"
              aria-label="진행 중이거나 입고확정된 발주차시 선택"
            >
              {visibleRuns.map((run) => (
                <Link
                  key={run.draftId}
                  href={
                    run.draftId === selectedDraftId
                      ? `/china-order-manager/drafts/${encodeURIComponent(run.draftId)}`
                      : `/china-order-manager?run=${encodeURIComponent(run.draftId)}`
                  }
                  prefetch={false}
                  className={`whitespace-nowrap rounded-xl border px-3.5 py-2 text-sm font-black ${
                    run.draftId === selectedDraftId
                      ? "border-blue-700 bg-blue-700 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-300 hover:bg-blue-50"
                  }`}
                >
                  {run.receiptConfirmedDate
                    ? `${run.receiptConfirmedDate} 입고확정`
                    : `${run.cycleStartDate} · ${run.stateLabel}`}
                </Link>
              ))}
            </nav>

          </div>
        </div>

        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          <SummaryCard
            label="현재 지출가능금액"
            value={
              budget.error === "CYCLE_SPEND_PAYMENT_EVIDENCE_REQUIRED" ? "결제 확인 대기" :
              budget.totalSpendingBudgetKrw > 0
                ? `${money.format(budget.totalSpendingBudgetKrw)}원`
                : "조회 대기"
            }
            note={
              budget.accrualStartMonth
                ? `${budget.accrualStartMonth === budget.accrualEndMonth ? budget.accrualStartMonth : `${budget.accrualStartMonth}~${budget.accrualEndMonth}`} 정상매출${budget.accruedAblyShippingDeductionKrw > 0 ? `에서 에이블리 ${money.format(budget.accruedAblyOrderCount)}건 × 3,000원 차감 후` : "의"} 50% - 실제 주문 ${money.format(budget.recordedSpendKrw)}원`
                : budget.error === "CYCLE_SPEND_PAYMENT_EVIDENCE_REQUIRED"
                  ? "실결제 자료 확인 후 잔액 계산"
                  : "월별 예산 적립 원장 확인 중"
            }
            tone="blue"
          />
          <SummaryCard
            label="1688 실제 결제"
            value={confirmedPurchase ? `${money.format(confirmedPurchase.actualOrderPaidKrwAtInternalFx)}원` : hasOrder ? "원본 확인 대기" : "주문 전"}
            note={confirmedPurchase ? "내부환율 환산 · 1688 서비스비 포함"
              : barcodeGoodsEstimateCny === null ? "1688 결제 원본 기준"
                : `온돌패스 상품 참고액 ${money.format(barcodeGoodsEstimateCny * INTERNAL_CHINA_PAYMENT_FX)}원`}
          />
          <SummaryCard
            label="1688 주문"
            value={`${money.format(barcodeOrderCount || (hasOrder ? purchase?.orderCount ?? 0 : 0))}건 · ${money.format(hasOrder ? actualOrderDisplayQuantity : 0)}개`}
            note={
              releasableQuantity > 0
                ? `실주문 ${money.format(actualOrderDisplayLineCount)}개 품목 줄 · 주문초안 예약 ${money.format(releasableQuantity)}개 (${money.format(releasableRows.length)}개 줄)`
                : `${money.format(actualOrderDisplayLineCount)}개 품목 줄`
            }
          />
          <SummaryCard
            label="입고 추적"
            value={`${money.format(receivedQuantity)} / ${money.format(orderedQuantity)}개`}
            note={`남은 미입고 ${money.format(inboundOpenQuantity)}개`}
          />
          <SummaryCard
            label="최종 실제지출"
            value={actualOutflowKrw ? `${money.format(actualOutflowKrw)}원` : "마감 전"}
            note={
              forwarderCostKrw
                ? `배송대행 실제비용 ${money.format(forwarderCostKrw)}원`
                : "전량 입고 후 최종 청구액 입력"
            }
            tone={actualOutflowKrw ? "emerald" : "slate"}
          />
        </div>

        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center justify-between text-xs font-bold text-slate-600">
            <span>실제 주문완료 누계 기준 예산 사용률</span>
            <span>{budget.error ? "확인 대기" : `${budgetUsage.toFixed(1)}%`}</span>
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-blue-600"
              style={{ width: `${budgetUsage}%` }}
            />
          </div>
          <p className="mt-2 text-[11px] leading-5 text-slate-500">
            배송대행지 국제운송·관세·부가세·라벨 작업비가 입력되면 최종 실제지출이 확정됩니다.
          </p>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 text-xs font-bold">
          <Legend tone="amber">노란색 · 사용자 직접 입력</Legend>
          <Legend tone="blue">파란색 · 자동 계산·원장</Legend>
          <Legend tone="emerald">초록색 · 완료·마감</Legend>
        </div>
      </section>

      {confirmedPurchase?.unassignedLineCount ? (
        <section className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-950">
          <strong>B-code 미연결 품목 {confirmedPurchase.unassignedLineCount}건</strong>의 배정을 확인하세요.
        </section>
      ) : null}

      {barcodeCompletion && hasOrder && !receiptOrderEvidence.ok ? (
        <section className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950">
          <strong>입고 원장 대조가 필요합니다.</strong> 실제 1688 결제 품목·수량, B-code 및 배송대행지 바코드 완료 근거가 정확히 일치하지 않아 입고 입력을 안전하게 차단했습니다. 주문 원가 상세의 미연결·수량을 확인한 뒤 새로고침하세요.
          <span className="ml-2 font-mono text-[11px] text-amber-700">
            {receiptOrderEvidence.error}
          </span>
        </section>
      ) : null}

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(320px,0.7fr)]">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span className="text-xs font-black tracking-[0.12em] text-amber-700">
                OPERATOR ACTIONS
              </span>
              <h2 className="mt-1 text-xl font-black text-slate-950">
                지금 해야 할 입력
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                자동 계산값은 건드리지 않고, 노란색 입력칸과 실행 버튼만 처리합니다.
              </p>
            </div>
            <Badge tone={actionNeeded ? "amber" : "emerald"}>
              {actionNeeded ? "작업 필요" : "현재 작업 없음"}
            </Badge>
          </div>

          <div
            id="purchase-run-input-workspace"
            className={`mt-4 scroll-mt-6 space-y-4 ${styles.inputScope}`}
          >
            {paymentEvidenceForEntry ? (
              <InternalChinaPaymentEvidencePanel
                key={selectedDraftId}
                draftId={selectedDraftId}
                orderCount={barcodeOrderCount}
              />
            ) : null}
            {costRows.map((row) => {
              const draft = selectedDrafts.find(
                (candidate) => candidate.draftId === row.draftId,
              );
              if (!draft) return null;
              if (!row.summary) {
                return draft.openQuantity > 0 ? (
                  <section
                    key={row.draftId}
                    className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
                  >
                    <strong>입고 입력용 원가요약 조회가 지연됐습니다.</strong>
                    <p className="mt-1 text-xs leading-5">
                      {row.warning} 원장은 변경되지 않았습니다. 잠시 뒤 새로고침하세요.
                    </p>
                  </section>
                ) : (
                  <InternalChinaForwarderCostFallback
                    key={row.draftId}
                    draftId={row.draftId}
                    cycleMonth={selectedMonth}
                    invoiceAmount={invoiceAmount}
                    warning={row.warning}
                  />
                );
              }
              return (
                <InternalChinaReceiptPanel
                  key={`${row.draftId}:${ondolpassObservation?.snapshotHash ?? "manual"}`}
                  draftId={row.draftId}
                  cycleMonth={selectedMonth}
                  invoiceAmount={invoiceAmount}
                  forwarderCost={row.summary}
                  lines={receiptWorkspaceLines}
                  observation={ondolpassObservationSummary}
                />
              );
            })}

            {transmissionConfirmed && voucherVerified && !forwarderDone && !costRows.length && (
              <InternalChinaForwarderCostFallback draftId={selectedDraftId} cycleMonth={selectedMonth}
                invoiceAmount={Number(voucherPosted?.invoiceKrw)} warning="입고 전표에 확정한 청구액으로 실제 총지출을 마감해 주세요." />
            )}
            {(currentFundingStored || (transmissionConfirmed && currentFundingTarget?.draftId === selectedDraftId)) && currentFundingTarget?.summary?.actualCostKrw ? (
              <InternalChinaFundingClosePanel
                draftId={currentFundingTarget.draftId}
                cycleMonth={selectedMonth}
                totalSpendingBudgetKrw={budget.totalSpendingBudgetKrw}
                actualForwarderCostKrw={currentFundingTarget.summary.actualCostKrw}
                actualTotalOutflowKrw={
                  currentFundingTarget.summary.actualTotalOutflowKrw ?? 0
                }
                stored={currentFundingStored}
                fundingEvidenceComplete={internalChinaFundingCloseMatchesForwarder(
                  currentFundingStored,
                  currentFundingTarget.summary,
                )}
              />
            ) : null}

            {!costRows.length && selectedRun?.state === "RELEASED" && !hasOrder ? (
              <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-950">
                이 발주차시는 실제 1688 주문 없이 종료되었습니다. 추가 입고·원가 입력이 없습니다.
              </section>
            ) : null}
          </div>
        </div>

        <aside className="rounded-2xl border border-slate-200 bg-slate-950 p-5 text-white shadow-sm">
          <span className="text-xs font-black tracking-[0.12em] text-cyan-300">
            PURCHASE RUN FLOW
          </span>
          <h2 className="mt-1 text-xl font-black">발주차시 처리 단계</h2>
          <div className="mt-5 space-y-3">
            <FlowStep
              number="1"
              title="발주차시 시작"
              state={selectedRun ? "done" : "wait"}
              detail={selectedRun ? `${selectedRun.cycleStartDate} 시작 · 이전 기준일 ${selectedRun.previousCycleStartDate || "첫 차시"}` : "이번 발주 시작하기를 누르세요"}
            />
            <FlowStep
              number="2"
              title="1688 주문"
              state={hasOrder ? "done" : selectedRun ? "active" : "wait"}
              detail={hasOrder ? "실제 주문 기록됨" : "중국 주문초안에서 5-1 원가·운임, 5-2 장바구니 진행"}
            />
            <FlowStep
              number="3"
              title="배송대행지 바코드 출력"
              state={barcodeStageDone ? "done" : hasOrder ? "active" : "wait"}
              detail={
                barcodeCompletion
                  ? `신청번호 ${barcodeCompletion.applicationNo} · ${money.format(barcodeCompletion.itemCount)}개 품목 완료 근거 확정`
                  : receiptDone
                    ? "기존 입고완료 차시 · 필요 시 주문정보로 다시 출력 가능"
                    : barcodeCompletionRead.error
                      ? "완료 원장 조회 지연 · 새로고침 필요"
                      : hasOrder
                        ? `${money.format(purchase?.assignedLineCount ?? selectedRows.length)}개 주문 품목 전달 · 온돌패스 주문번호로 B-code 자동연결`
                        : "실주문 후 진행"
              }
              href={
                hasOrder
                  ? `/freight-barcode-request/monthly?month=${encodeURIComponent(selectedMonth)}&draft=${encodeURIComponent(selectedDraftId)}`
                  : undefined
              }
              actionLabel="바코드 출력으로 이동"
            />
            <FlowStep
              number="4"
              title="입고"
              state={
                receiptDone || physicalSaved
                  ? "done"
                  : barcodeCompletion && hasOrder
                    ? "active"
                    : "wait"
              }
              detail={
                physicalSaved && physical
                  ? `온돌패스 실입고 ${money.format(physical.quantity)}개 확정 · 원가 반영 대기`
                  : receiptDone
                  ? "추적 품목 입고 완료"
                  : !barcodeCompletion
                    ? "바코드 업무 종결 후 진행"
                    : paymentEvidenceForEntry
                      ? "업무센터 5-5에서 결제·환불 대조 결과를 확인하세요."
                      : !confirmedPurchase || !receiptOrderEvidence.ok
                        ? "실결제·바코드·수량 원장 대조 필요"
                        : inboundOpenQuantity
                          ? `남은 미입고 ${money.format(inboundOpenQuantity)}개`
                          : "입고 수량 입력 대기"
              }
              href={
                paymentEvidenceForEntry
                  ? "#purchase-run-payment-check"
                  : barcodeCompletion && hasOrder && costRows.length > 0
                    ? "#purchase-run-input-workspace"
                    : undefined
              }
              actionLabel={
                paymentEvidenceForEntry
                  ? "5-5 결제 대조 안내"
                  : receiptDone ? "입고·원가 입력 보기" : "입고 처리로 이동"
              }
            >
              {physical && physicalSaved === false && <PhysicalReceiptConfirm draftId={physical.draftId} snapshotHash={physical.snapshotHash}
                evidenceHash={physical.evidenceHash} quantity={physical.quantity} disposed={physical.disposed} quantityDifferences={physical.quantityDifferences} />}
              {physicalSaved === null && <p className="text-xs text-amber-200">실입고 확정 기록 조회 지연 · 새로고침해 주세요.</p>}
              {orderReview && <p className="text-xs text-white">주문 총액 일치 {orderReview.rows.filter(r => r.matched).length}/{orderReview.rows.length}건
                {" · "}1688 품목 원가 확인 {orderReview.rows.filter(r => r.nativeCost).length}건
                {orderReview.rows.some(r => r.refundCheck) && " · 환불 확인 대기 " + orderReview.rows.filter(r => r.refundCheck).length + "건"}</p>}
              {(voucherDone || (physicalSaved && invoiceAmount)) && (voucherStage === undefined || voucherPosted === undefined
                ? <p role="status">입고 전표 조회가 지연되고 있습니다.</p>
                : <InboundVoucherEntry draftId={selectedDraftId} hash={String(voucherStage?.hash ?? "")} posted={voucherDone} />)}
              {orderReview === undefined && <p className="text-xs text-amber-200">주문 총액 대조 결과 조회 지연</p>}
            </FlowStep>
            <FlowStep
              number="5"
              title="배송대행 실제비용·원가"
              id="purchase-run-forwarder-cost"
              state={forwarderDone || voucherDone ? "done" : invoiceScope || receiptDone ? "active" : "wait"}
              detail={forwarderDone
                ? `실제 부대비용 ${money.format(forwarderCostKrw)}원`
                : voucherDone ? "저장한 청구액을 판매가용 원가에 배분했습니다."
                : invoiceScope ? "청구액을 먼저 저장할 수 있습니다. 원가는 결제 대조와 전량 입고 후 확정합니다."
                : receiptDone ? "최종 청구액 직접 입력" : "배송대행지 바코드 출력 후 입력"}
              href={receiptDone && costRows.length > 0 ? "#purchase-run-input-workspace" : undefined}
              actionLabel={forwarderDone ? "실제비용·원가 내역 보기" : "실제비용·원가 입력"}
            >
              {invoiceScope && !voucherDone && (invoiceRead.failed
                ? <p role="alert" className="mt-2 text-sm text-amber-200">저장된 청구액을 읽지 못했습니다. 새로고침해 주세요.</p>
                : <ForwarderInvoiceEntry key={`${invoiceScope.draftId}:${invoiceScope.evidenceHash}:${invoiceRead.invoice?.revision ?? ""}`}
                    draftId={invoiceScope.draftId} cycleMonth={selectedMonth} evidenceHash={invoiceScope.evidenceHash}
                    invoice={invoiceRead.invoice} />)}
            </FlowStep>
            {selectedDraftId && <ManualReceiptPanel key={selectedDraftId} month={selectedMonth} draftId={selectedDraftId} ready={receiptDone && (voucherDone ? voucherVerified : forwarderDone)}>
              <ReceiptRestockAlerts key={"sms-" + selectedDraftId} draftId={selectedDraftId} />
            </ManualReceiptPanel>}
            <FlowStep
              number="7"
              title="SEO 신규등록·물갈이 편입"
              state={transmissionConfirmed ? "done" : manual?.done ? "active" : "wait"}
              detail={transmissionConfirmed ? "이번 차시의 6개 그룹 등록·편입 확인 완료" : manual?.done ? "등록할 상품을 확인하고 실행 버튼을 누르세요." : "6단계 완료 후 등록할 수 있습니다. SEO 자료는 미리 준비할 수 있습니다."}
            >
              {receiptDone && selectedDraftId && <ReceiptSeoPanel key={"seo-" + selectedDraftId} draftId={selectedDraftId} month={selectedMonth} canRegister={manual?.done === true} />}
            </FlowStep>
            <FlowStep
              number="8"
              title="자금 마감"
              href={transmissionConfirmed && !fundingDone ? currentFundingTarget ? "#monthly-funding-close" : "#purchase-run-input-workspace" : undefined}
              actionLabel="월 자금 마감 보기"
              state={fundingDone ? "done" : transmissionConfirmed ? "active" : "wait"}
              detail={
                fundingDone
                  ? "WorldFirst·한국계좌 마감 완료"
                  : !transmissionConfirmed ? "7단계 SEO 등록·물갈이 편입 확인 후 진행" : forwarderDone ? "월 자금 마감 입력으로 이동" : "송신 확인 완료 · 실제 원가 마감 후 월 자금 마감을 진행하세요."
              }
            />
          </div>
          <p className="mt-5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-3 text-xs leading-5 text-slate-300">
            주문 후 배송대행지 바코드 출력에서 이 발주차시의 주문번호·B-code를 온돌패스 신청서와 연결합니다. 입고확정을 완료하면 그 날짜로 이력이 닫히고, 다음 발주차시를 새로 시작할 수 있습니다.
          </p>
        </aside>
      </section>

      <details
        className={`${styles.detailsCard} rounded-2xl border border-blue-200 bg-white shadow-sm`}
      >
        <summary className="flex items-center justify-between gap-4 px-5 py-4">
          <div>
            <span className="text-xs font-black tracking-[0.12em] text-blue-700">
              ACTUAL 1688 COST
            </span>
            <h2 className="mt-1 text-lg font-black text-slate-950">
              1688 전체 주문 원가 원본 기록
            </h2>
          </div>
          <div className="flex items-center gap-3">
            {confirmedPurchase && purchase ? (
              <span className="hidden text-right text-xs font-bold leading-5 text-slate-600 lg:block">
                상품 {cny.format(purchase.goodsPaidCny)}위안 · 중국내운임 {cny.format(purchase.domesticChinaFreightCny)}위안
                <br />
                서비스비 {cny.format(purchase.serviceFeeCny)}위안 · 합계 {cny.format(purchase.actualOrderPaidCny)}위안
              </span>
            ) : null}
            <span className={`${styles.detailsChevron} text-lg text-slate-400`}>⌄</span>
          </div>
        </summary>
        <div className="border-t border-blue-100 p-5">
          {confirmedPurchase && purchase ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <MiniCard label="상품대금" value={`${cny.format(purchase.goodsPaidCny)}위안`} />
                <MiniCard label="중국내운임" value={`${cny.format(purchase.domesticChinaFreightCny)}위안`} tone="violet" />
                <MiniCard label="1688 서비스비" value={`${cny.format(purchase.serviceFeeCny)}위안`} tone="violet" />
                <MiniCard label="1688 결제합계" value={`${cny.format(purchase.actualOrderPaidCny)}위안`} tone="blue" />
                <MiniCard label={`내부환율 ${cny.format(purchase.exchangeRateKrwPerCny)}원`} value={`${money.format(purchase.actualOrderPaidKrwAtInternalFx)}원`} tone="blue" />
              </div>
              <p className="mt-3 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs font-bold leading-5 text-blue-950">
                이 영역은 1688 전체 결제 스냅샷을 보존하는 감사용 원본입니다. 4·5단계의 입고수량과 배부 원가는 완료 처리한 최종 바코드 파일에 포함된 B-code만 사용합니다. 국제운송·관세·부가세·라벨 작업 등 배송대행지 최종 청구액은 위 사용자 입력 단계에서 별도 마감합니다.
              </p>
              <div className="mt-4 max-h-[520px] overflow-auto rounded-xl border border-slate-200">
                <table className="min-w-[1180px] text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-50 font-bold text-slate-500">
                    <tr>
                      <th className="px-3 py-3">B-code / 상품</th>
                      <th className="px-3 py-3">주문번호</th>
                      <th className="px-3 py-3 text-right">수량</th>
                      <th className="px-3 py-3 text-right">상품대금</th>
                      <th className="px-3 py-3 text-right">중국내운임</th>
                      <th className="px-3 py-3 text-right">서비스비</th>
                      <th className="px-3 py-3 text-right">실제 결제</th>
                      <th className="px-3 py-3">연결</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {purchase.lines.map((line, index) => (
                      <tr key={`${line.draftId}:${line.orderNumber}:${line.barcode}:${index}`}>
                        <td className="px-3 py-3">
                          <strong className="font-mono text-slate-950">
                            {line.barcode}
                          </strong>
                          <span className="mt-1 block text-slate-600">
                            {[line.modelNo, line.modelName, line.chinaOption]
                              .filter(Boolean)
                              .join(" · ") || "상품정보 없음"}
                          </span>
                        </td>
                        <td className="px-3 py-3 font-mono text-slate-600">
                          {line.orderNumber || "-"}
                        </td>
                        <td className="px-3 py-3 text-right font-bold">
                          {money.format(line.quantity)}
                        </td>
                        <td className="px-3 py-3 text-right">
                          {cny.format(line.goodsPaidCny)}위안
                        </td>
                        <td className="px-3 py-3 text-right font-bold text-blue-700">
                          {cny.format(line.domesticChinaFreightCny)}위안
                        </td>
                        <td className="px-3 py-3 text-right font-bold text-violet-700">
                          {cny.format(line.serviceFeeCny)}위안
                        </td>
                        <td className="px-3 py-3 text-right font-black text-slate-950">
                          {cny.format(line.actualLinePaidCny)}위안
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`rounded-full border px-2 py-1 text-[11px] font-black ${
                              line.assigned
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-rose-200 bg-rose-50 text-rose-800"
                            }`}
                          >
                            {line.assigned ? "B-code 연결" : "배정 필요"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                선택한 발주차시의 1688 결제 원본을 확인해 주세요.
            </p>
          )}
        </div>
      </details>

      <details
        className={`${styles.detailsCard} rounded-2xl border border-slate-200 bg-white shadow-sm`}
      >
        <summary className="flex items-center justify-between gap-4 px-5 py-4">
          <div>
            <span className="text-xs font-black tracking-[0.12em] text-slate-500">
              RECEIPT DATE ARCHIVE
            </span>
            <h2 className="mt-1 text-lg font-black text-slate-950">
              입고확정일별 발주 이력
            </h2>
          </div>
          <span className={`${styles.detailsChevron} text-lg text-slate-400`}>⌄</span>
        </summary>
        <div className="border-t border-slate-200 p-5">
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="min-w-[1040px] text-left text-xs">
              <thead className="bg-slate-50 font-bold text-slate-500">
                <tr>
                  <th className="px-3 py-3">입고확정일</th>
                  <th className="px-3 py-3">발주시작일</th>
                  <th className="px-3 py-3">상태</th>
                  <th className="px-3 py-3 text-right">품목 / 요청</th>
                  <th className="px-3 py-3 text-right">1688 결제</th>
                  <th className="px-3 py-3 text-right">주문 / 입고 / 미입고</th>
                  <th className="px-3 py-3">실제 원가</th>
                  <th className="px-3 py-3">보기</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runHistory.map((run) => {
                  const runMonth = run.cycleStartDate.slice(0, 7);
                  const runPurchase = selectInternalChinaPurchaseSummaryForDraft(
                    purchaseByMonth.get(runMonth) ?? null,
                    run.draftId,
                  );
                  const runForwarder = forwarderCloses.find(
                    (row) => row.draftId === run.draftId,
                  );
                  return (
                    <tr key={run.draftId}>
                      <td className="px-3 py-3 font-black text-slate-950">
                        {run.receiptConfirmedDate ||
                          (run.state === "RELEASED" ? "입고 없음 · 종료" : "진행 중")}
                      </td>
                      <td className="px-3 py-3 font-mono text-slate-700">
                        {run.cycleStartDate}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`rounded-full border px-2 py-1 text-[11px] font-black ${
                            run.state === "RECEIVED"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                              : "border-amber-200 bg-amber-50 text-amber-800"
                          }`}
                        >
                          {run.stateLabel}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right font-bold">
                        {money.format(run.lineCount)}종 / {money.format(run.requestedQuantity)}개
                      </td>
                      <td className="px-3 py-3 text-right font-bold text-blue-700">
                        {runPurchase?.paymentEvidenceHash
                          ? `${money.format(runPurchase.actualOrderPaidKrwAtInternalFx)}원`
                          : "-"}
                      </td>
                      <td className="px-3 py-3 text-right">
                        {money.format(run.orderedQuantity)} / {money.format(run.receivedQuantity)} / {money.format(run.openQuantity)}
                      </td>
                      <td className="px-3 py-3">
                        {runForwarder ? (
                          <span className="font-black text-emerald-700">마감</span>
                        ) : run.orderedQuantity > 0 && run.openQuantity === 0 ? (
                          <span className="font-black text-amber-700">입력 대기</span>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <Link
                          href={`/china-order-manager?run=${encodeURIComponent(run.draftId)}`}
                          className="font-black text-blue-700 hover:underline"
                        >
                          차시 상세
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </details>

      <details
        className={`${styles.detailsCard} rounded-2xl border border-slate-200 bg-white shadow-sm`}
      >
        <summary className="flex items-center justify-between gap-4 px-5 py-4">
          <div>
            <span className="text-xs font-black tracking-[0.12em] text-slate-500">
              DETAIL LEDGER
            </span>
            <h2 className="mt-1 text-lg font-black text-slate-950">
              {selectedRun
                ? `${selectedRun.receiptConfirmedDate || selectedRun.cycleStartDate} 발주·입고 상세 원장`
                : "발주·입고 상세 원장"}
            </h2>
          </div>
          <span className={`${styles.detailsChevron} text-lg text-slate-400`}>⌄</span>
        </summary>
        <div className="border-t border-slate-200 p-5">
          <div className="mb-3 flex flex-wrap gap-3 text-xs text-slate-500">
            <span>원장 줄 {money.format(selectedRows.length)}건</span>
            <span>이벤트 중복 {money.format(ledger.duplicateEventCount)}건</span>
            <span>형식 제외 {money.format(ledger.invalidEventCount)}건</span>
          </div>
          <div className="max-h-[660px] overflow-auto rounded-xl border border-slate-200">
            <table className="min-w-[1050px] text-left text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50 font-bold text-slate-500">
                <tr>
                  <th className="px-3 py-3">B-code / 원본 줄</th>
                  <th className="px-3 py-3">상태</th>
                  <th className="px-3 py-3 text-right">요청</th>
                  <th className="px-3 py-3 text-right">실주문</th>
                  <th className="px-3 py-3 text-right">정상입고</th>
                  <th className="px-3 py-3 text-right">취소·해제</th>
                  <th className="px-3 py-3 text-right">미입고 / 예약</th>
                  <th className="px-3 py-3">최근 갱신</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {selectedRows.length ? (
                  selectedRows.map((row) => (
                    <tr key={row.id}>
                      <td className="px-3 py-3">
                        <strong className="font-mono text-slate-950">
                          {row.barcode}
                        </strong>
                        <span className="mt-1 block max-w-sm truncate text-slate-500">
                          {row.sourceLineId}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2 py-1 text-[11px] font-black ${statusTone(row.status)}`}
                        >
                          {statusLabel(row.status)}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right font-semibold">
                        {money.format(row.requestedQuantity)}
                      </td>
                      <td className="px-3 py-3 text-right font-semibold">
                        {money.format(row.orderedQuantity)}
                      </td>
                      <td className="px-3 py-3 text-right font-semibold">
                        {money.format(row.receivedQuantity)}
                      </td>
                      <td className="px-3 py-3 text-right font-semibold">
                        {money.format(row.cancelledQuantity)}
                      </td>
                      <td className="px-3 py-3 text-right font-black text-blue-700">
                        {row.orderedQuantity > 0
                          ? money.format(row.openQuantity)
                          : row.openQuantity > 0
                            ? `예약 ${money.format(row.openQuantity)}`
                            : "0"}
                      </td>
                      <td className="px-3 py-3 text-slate-500">
                        {new Date(row.updatedAt).toLocaleString("ko-KR")}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={8} className="px-3 py-10 text-center text-slate-500">
                      선택한 발주차시의 발주·입고 원장 줄이 없습니다.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </details>

      {warnings.length ? (
        <details
          className={`${styles.detailsCard} rounded-xl border border-amber-200 bg-amber-50`}
        >
          <summary className="flex items-center justify-between gap-3 px-4 py-3 text-xs font-black text-amber-900">
            <span>시스템 조회 경고 {warnings.length}건</span>
            <span className={styles.detailsChevron}>⌄</span>
          </summary>
          <div className="border-t border-amber-200 px-4 py-3 text-xs leading-5 text-amber-900">
            {warnings.slice(0, 8).join(" · ")}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function Badge({
  children,
  tone,
}: {
  children: ReactNode;
  tone: "blue" | "amber" | "emerald";
}) {
  const className =
    tone === "emerald"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : tone === "amber"
        ? "border-amber-200 bg-amber-50 text-amber-800"
        : "border-blue-200 bg-blue-50 text-blue-800";
  return (
    <span className={`rounded-full border px-2.5 py-1 text-xs font-black ${className}`}>
      {children}
    </span>
  );
}

function Legend({
  children,
  tone,
}: {
  children: ReactNode;
  tone: "blue" | "amber" | "emerald";
}) {
  const className =
    tone === "emerald"
      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
      : tone === "amber"
        ? "border-amber-300 bg-amber-50 text-amber-900"
        : "border-blue-200 bg-blue-50 text-blue-800";
  return (
    <span className={`rounded-full border px-3 py-1.5 ${className}`}>
      {children}
    </span>
  );
}

function SummaryCard({
  label,
  value,
  note,
  tone = "slate",
}: {
  label: string;
  value: string;
  note: string;
  tone?: "slate" | "blue" | "amber" | "emerald";
}) {
  const className =
    tone === "blue"
      ? "border-blue-200 bg-blue-50"
      : tone === "amber"
        ? "border-amber-200 bg-amber-50"
        : tone === "emerald"
          ? "border-emerald-200 bg-emerald-50"
          : "border-slate-200 bg-white";
  return (
    <article className={`rounded-xl border p-4 ${className}`}>
      <p className="text-[11px] font-bold text-slate-500">{label}</p>
      <strong className="mt-1 block break-words text-lg font-black text-slate-950">
        {value}
      </strong>
      <p className="mt-1 text-[11px] leading-5 text-slate-500">{note}</p>
    </article>
  );
}

function MiniCard({
  label,
  value,
  tone = "slate",
}: {
  label: string;
  value: string;
  tone?: "slate" | "blue" | "violet";
}) {
  const className =
    tone === "blue"
      ? "border-blue-200 bg-blue-50"
      : tone === "violet"
        ? "border-violet-200 bg-violet-50"
        : "border-slate-200 bg-white";
  return (
    <article className={`rounded-xl border p-3 ${className}`}>
      <p className="text-[11px] font-bold text-slate-500">{label}</p>
      <strong className="mt-1 block text-base font-black text-slate-950">
        {value}
      </strong>
    </article>
  );
}

function FlowStep({
  id, children, number,
  title,
  state,
  detail,
  href,
  actionLabel,
}: {
  id?: string;
  children?: ReactNode;
  number: string;
  title: string;
  state: "done" | "active" | "wait";
  detail: string;
  href?: string;
  actionLabel?: string;
}) {
  const marker =
    state === "done"
      ? "bg-emerald-400 text-emerald-950"
      : state === "active"
        ? "bg-amber-300 text-amber-950"
        : "bg-slate-700 text-slate-300";
  const border =
    state === "done"
      ? "border-emerald-900/60"
      : state === "active"
        ? "border-amber-800/60"
        : "border-slate-800";
  // Let the browser reveal an anchor inside closed disclosure content.
  const ActionLink = href?.startsWith("#") ? "a" : Link;
  return (
    <div id={id} className={`flex scroll-mt-8 gap-3 rounded-xl border bg-slate-900 p-3 ${border}`}>
      <span className={`grid size-8 shrink-0 place-items-center rounded-lg text-sm font-black ${marker}`}>
        {state === "done" ? "✓" : number}
      </span>
      <div className="min-w-0 flex-1">
        <strong className="text-sm text-white">{title}</strong>
        <p className="mt-1 text-xs leading-5 text-slate-400">{detail}</p>
        {children}
        {href && actionLabel ? (
          <ActionLink
            href={href}
            className="mt-2 inline-flex rounded-lg border border-cyan-500/60 bg-cyan-400/10 px-3 py-1.5 text-xs font-black text-cyan-200 hover:bg-cyan-400/20"
          >
            {actionLabel} →
          </ActionLink>
        ) : null}
      </div>
    </div>
  );
}
