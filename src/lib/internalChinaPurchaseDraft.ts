import { expand1688ProductNumber } from "../../public/product-launch-tracker-app/lib/supplier-identity.mjs";
import { assertPurchaseLinksAllowed } from "@/lib/supplierPurchaseGuard";
import { createHash } from "node:crypto";
import { loadManualPurchaseRun, type ManualPurchaseRun } from "@/lib/purchaseRunMode";
import { internalChinaOrderEvidenceIssues } from "@/lib/internalChinaOrderEvidence";
import { PURCHASE_DRAFT_EXECUTION_LINE_LIMIT } from "@/lib/purchaseDraftLimits";
import { calculateInternalChinaOrderedSpendKrw } from "@/lib/internalChinaPurchaseOrderSpend";
import {
  CHINA_ORDER_EVENT_OPERATION_TYPE,
  loadChinaOrderLedger,
  normalizeChinaOrderCommitmentEvent,
} from "@/lib/chinaOrderLedger";
import {
  DEFAULT_PAYMENT_FEE_MULTIPLIER,
  DEFAULT_PURCHASE_COST_MULTIPLIER,
} from "@/lib/productDecisionEngine/portfolio";
import { loadProductPlanningSnapshot } from "@/lib/productDecisionLiveRefresh";
import { normalizePurchaseBundleUnit } from "@/lib/purchaseDraftQuantityRounding";
import { loadProductLaunchPurchaseMetadataByBarcode } from "@/lib/productLaunchPurchaseMetadata";
import { resolveDraftSupplierLink } from "@/lib/productLaunchPurchaseMetadataCore";
import { loadShoplingCurrentModelSnapshot } from "@/lib/shopling/shoplingCurrentModelIdentity";
import { seoulCalendarMonth } from "@/lib/monthlyPurchasePolicy";
import {
  isPurchaseRunCycleBasis,
  seoulDateFromTimestamp,
} from "@/lib/purchaseRunCycle";
import {
  createSupabaseAdminClient,
  createSupabaseAdminHeaders,
} from "@/lib/supabase/admin";
import {
  purchaseBarcodeMetadataCandidates,
} from "@/lib/purchaseSkuCanonicalization";
import {
  internalChinaStockInputMode,
  type InternalChinaStockInputMode,
} from "@/lib/internalChinaStockInputPolicy";
import { loadReceiptStockHeads } from "./receiptStockStore";
import { purchaseReplacementTrustedPayloadRows } from "@/lib/purchaseReplacementDraftLineage";
import {
  loadPurchasePlanningFx,
  planningDraftRate,
  readConsistentPurchasePlanningFx,
  readPurchasePlanningFx,
  type PurchasePlanningFx,
} from "@/lib/purchasePlanningFx";

export const INTERNAL_CHINA_PURCHASE_PREP_OPERATION_TYPE =
  "INTERNAL_CHINA_PURCHASE_PREP";
export const INTERNAL_CHINA_FIXED_KRW_PER_CNY = 230;
export const INTERNAL_CHINA_ORDER_COST_MULTIPLIER =
  DEFAULT_PURCHASE_COST_MULTIPLIER;
export const INTERNAL_CHINA_PAYMENT_FEE_MULTIPLIER =
  DEFAULT_PAYMENT_FEE_MULTIPLIER;

const SOURCE_SYSTEM = "fast-purchase-mvp";
const PREP_SOURCE = "ops-center-internal-china-order";
const DRAFT_ID = /^fast-purchase-draft:[a-f0-9]{20}$/;
const BARCODE = /^[A-Z]{3}\d+-\d+$/;
const MANUAL_QUANTITY_MAX = 9_999;

type ChinaOrderLedgerRead = Awaited<ReturnType<typeof loadChinaOrderLedger>>;

export type InternalChinaPurchaseDraftStatus = "DRAFT" | "ORDERED";

export type InternalChinaPurchaseDraftLine = {
  barcode: string;
  bundleUnit: number;
  bundleUnitUpdatedAt: string | null;
  modelNo: string;
  modelName: string;
  productName: string;
  saleOption: string;
  chinaOption: string;
  supplierLink: string;
  supplierLinkFromTracker?: true;
  quantity: number;
  unitPriceCny: number;
  freightGroupId: string;
  domesticChinaFreightCny: number;
  orderNumber: string;
  note: string;
  stockInputMode: InternalChinaStockInputMode;
};

export type InternalChinaPurchaseDraft = {
  manualRun?: ManualPurchaseRun;
  draftId: string;
  cycleMonth: string;
  cycleMode: "ON_DEMAND" | "MONTHLY_LEGACY";
  cycleKey: string | null;
  cycleStartDate: string;
  previousCycleStartDate: string | null;
  revenueRangeStartDate: string | null;
  revenueRangeEndDate: string | null;
  cycleBootstrap: boolean;
  status: InternalChinaPurchaseDraftStatus;
  exchangeRateKrwPerCny: number;
  internalOrderCostMultiplier: number;
  paymentFeeMultiplier: number;
  planningFx?: PurchasePlanningFx;
  lineCount: number;
  totalQuantity: number;
  createdFrom: "FAST_PURCHASE_RESERVED";
  sourceUpdatedAt: string;
  savedAt: string | null;
  metadataWarnings: string[];
  lines: InternalChinaPurchaseDraftLine[];
  externalOrderExecuted: false;
  actualOrderPaidKrwAtInternalFx?: number;
  verifiedPayment?: {
    evidenceHash: string;
    goodsKrw: number;
    domesticFreightKrw: number;
    serviceFeeKrw: number;
    paidKrw: number;
    worldFirstFeeKrw: number;
  };
};

export type InternalChinaPurchaseDraftInput = {
  // Kept only so an older browser payload remains backward compatible. The
  // operator can no longer change the internal KRW/CNY basis from this page.
  exchangeRateKrwPerCny?: unknown;
  lines?: Array<{
    barcode?: unknown;
    saleOption?: unknown;
    chinaOption?: unknown;
    supplierLink?: unknown;
    quantity?: unknown;
    unitPriceCny?: unknown;
    freightGroupId?: unknown;
    domesticChinaFreightCny?: unknown;
    orderNumber?: unknown;
    note?: unknown;
  }>;
};

type StoredPrepRow = {
  result_snapshot?: unknown;
  started_at?: unknown;
  updated_at?: unknown;
};

type EditableLine = Pick<
  InternalChinaPurchaseDraftLine,
  | "chinaOption"
  | "supplierLink"
  | "unitPriceCny"
  | "freightGroupId"
  | "domesticChinaFreightCny"
  | "orderNumber"
  | "note"
>;

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

function normalizeBarcode(value: unknown) {
  return text(value).toUpperCase().replace(/\s+/g, "");
}

function integer(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function decimal(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function signedDecimal(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function validDraftId(value: unknown) {
  const draftId = text(value);
  if (!DRAFT_ID.test(draftId)) {
    throw new Error("INTERNAL_CHINA_DRAFT_ID_INVALID");
  }
  return draftId;
}

function normalizedModelNo(value: unknown, fallback: string) {
  const candidate = text(value);
  return candidate && !/^LEGACY-/i.test(candidate) ? candidate : fallback;
}

function normalizeSupplierLink(value: unknown) {
  const candidate = expand1688ProductNumber(text(value));
  if (!candidate) return "";
  if (candidate.length > 4000) {
    throw new Error("중국 주문링크는 4,000자 이하로 입력하세요.");
  }
  try {
    const url = new URL(candidate);
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("INVALID_PROTOCOL");
    }
    return url.toString();
  } catch {
    throw new Error("중국 주문링크는 올바른 http/https 주소여야 합니다.");
  }
}

function prepSourceEventId(draftId: string) {
  return `internal-china-purchase-prep:${draftId}`;
}

function correlationId(draftId: string) {
  return `internal-china-purchase:${draftId}`;
}

function supabaseConnection() {
  const baseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/$/, "");
  const secret = (
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  )?.trim();
  if (!baseUrl || !secret) throw new Error("SUPABASE_ADMIN_NOT_CONFIGURED");
  return { baseUrl, secret };
}

function effectiveCommitmentQuantity(row: {
  openQuantity: number;
  committedQuantity: number;
  cancelledQuantity: number;
}) {
  if (row.openQuantity > 0) return row.openQuantity;
  return Math.max(0, row.committedQuantity - row.cancelledQuantity);
}

async function currentCommitments(
  draftId: string,
  preloadedLedger?: ChinaOrderLedgerRead,
  allowEmpty = false,
) {
  const ledger = preloadedLedger ?? await loadChinaOrderLedger();
  if (ledger.error) {
    throw new Error(`CHINA_ORDER_LEDGER_UNAVAILABLE:${ledger.error}`);
  }
  const commitments = ledger.commitments
    .filter(
      (row) =>
        row.sourceSystem === SOURCE_SYSTEM &&
        row.sourceRunId === draftId &&
        row.openQuantity > 0,
    )
    .sort((left, right) => left.barcode.localeCompare(right.barcode));
  if (!commitments.length) {
    const progressed = ledger.commitments
      .filter(
        (row) =>
          row.sourceSystem === SOURCE_SYSTEM &&
          row.sourceRunId === draftId &&
          effectiveCommitmentQuantity(row) > 0,
      )
      .sort((left, right) => left.barcode.localeCompare(right.barcode));
    if (progressed.length) return progressed;
    if (allowEmpty) return [];
    throw new Error("INTERNAL_CHINA_DRAFT_NOT_FOUND");
  }
  return commitments;
}

async function readSavedPrep(draftId: string) {
  const admin = await createSupabaseAdminClient();
  if (!admin) return null;
  const result = await admin
    .from("commerce_operation_runs")
    .select("result_snapshot,started_at,updated_at")
    .eq("operation_type", INTERNAL_CHINA_PURCHASE_PREP_OPERATION_TYPE)
    .eq("source_event_id", prepSourceEventId(draftId))
    .maybeSingle();
  if (result.error || !result.data || typeof result.data !== "object") return null;
  const row = result.data as StoredPrepRow;
  const resultSnapshot = object(row.result_snapshot);
  const snapshot = object(resultSnapshot.snapshot);
  if (text(snapshot.draftId) !== draftId || !Array.isArray(snapshot.lines)) {
    return null;
  }
  return {
    snapshot,
    savedAt:
      text(row.updated_at) ||
      text(row.started_at) ||
      text(snapshot.savedAt) ||
      null,
  };
}

async function buildMetadataByBarcode(barcodes: string[]) {
  const warnings: string[] = [];
  const [planningRead, trackerRead] = await Promise.all([
    (barcodes.length ? loadProductPlanningSnapshot() : Promise.resolve(null))
      .then((value) => ({ value, error: null as unknown }))
      .catch((error: unknown) => ({ value: null, error })),
    (barcodes.length ? loadProductLaunchPurchaseMetadataByBarcode() : Promise.resolve(null))
      .then((value) => ({ value, error: null as unknown }))
      .catch((error: unknown) => ({ value: null, error })),
  ]);
  const planning = planningRead.value;
  const tracker = trackerRead.value;
  if (planningRead.error) {
    warnings.push(
      `Product Master 표시정보를 일부 불러오지 못했습니다: ${
        planningRead.error instanceof Error ? planningRead.error.message : "UNKNOWN"
      }`,
    );
  }
  if (trackerRead.error) {
    warnings.push(
      `상품출시 구매정보를 불러오지 못했습니다: ${
        trackerRead.error instanceof Error ? trackerRead.error.message : "UNKNOWN"
      }`,
    );
  } else if (tracker?.error) {
    warnings.push(`상품출시 구매정보 경고: ${tracker.error}`);
  }

  const planningByBarcode = new Map(
    (planning?.products ?? [])
      .filter((row) => row.skuActive !== false)
      .map((row) => [normalizeBarcode(row.barcode), row] as const),
  );

  const goodsKeysByBarcode = new Map<string, string[]>();
  for (const barcode of barcodes) {
    const profile = purchaseBarcodeMetadataCandidates(barcode)
      .map((candidate) => planningByBarcode.get(candidate))
      .find(Boolean);
    const goodsKeys = [
      ...new Set(
        (profile?.listings ?? [])
          .filter((listing) => listing.active !== false)
          .map((listing) => text(listing.goodsKey))
          .filter((goodsKey) => /^\d+$/.test(goodsKey)),
      ),
    ].sort((left, right) => Number(left) - Number(right));
    goodsKeysByBarcode.set(barcode, goodsKeys);
  }

  const liveByBarcode = new Map<
    string,
    { modelNo: string | null; modelName: string | null }
  >();
  const allGoodsKeys = [...new Set([...goodsKeysByBarcode.values()].flat())];
  if (allGoodsKeys.length) {
    try {
      const live = await loadShoplingCurrentModelSnapshot(allGoodsKeys);
      const byGoodsKey = new Map(
        live.rows.map((row) => [row.goodsKey, row] as const),
      );
      for (const [barcode, goodsKeys] of goodsKeysByBarcode) {
        const sourceRows = goodsKeys
          .map((goodsKey) => byGoodsKey.get(goodsKey))
          .filter((row): row is NonNullable<typeof row> => Boolean(row));
        const modelNos = [
          ...new Set(
            sourceRows
              .filter((row) => row.state === "EXACT_AAA")
              .flatMap((row) => row.modelNos.map(text).filter(Boolean)),
          ),
        ];
        const modelNames = [
          ...new Set(
            sourceRows.flatMap((row) =>
              row.modelNames.map(text).filter(Boolean),
            ),
          ),
        ];
        liveByBarcode.set(barcode, {
          modelNo: modelNos.length === 1 ? modelNos[0] : null,
          modelName: modelNames.length ? modelNames.join(" / ") : null,
        });
      }
    } catch (error) {
      warnings.push(
        `Shopling 모델명 표시정보를 불러오지 못했습니다: ${
          error instanceof Error ? error.message : "UNKNOWN"
        }`,
      );
    }
  }

  return { planningByBarcode, tracker, liveByBarcode, warnings };
}

async function buildBaseDraft(
  draftIdInput: unknown,
  options?: { ledger?: ChinaOrderLedgerRead },
): Promise<InternalChinaPurchaseDraft> {
  const draftId = validDraftId(draftIdInput);
  const [ledger, manual] = await Promise.all([options?.ledger ?? loadChinaOrderLedger(), loadManualPurchaseRun(draftId)]);
  const commitments = await currentCommitments(draftId, ledger, Boolean(manual));
  const trustedPayloadRows = purchaseReplacementTrustedPayloadRows(
    ledger.commitments,
    commitments,
    draftId,
    new Set(commitments.map((row) => row.barcode)),
  );
  const barcodes = [
    ...new Set(
      commitments.flatMap((row) =>
        purchaseBarcodeMetadataCandidates(row.barcode),
      ),
    ),
  ];
  const [{ planningByBarcode, tracker, liveByBarcode, warnings }, stockHeads] = await Promise.all([
    buildMetadataByBarcode(barcodes), loadReceiptStockHeads(barcodes),
  ]);

  const lines = commitments.map(
    (commitment): InternalChinaPurchaseDraftLine => {
      // Keep the ledger identity unchanged while an old Draft is still open.
      // A recalculation replaces legacy aliases with the canonical B-code;
      // rewriting an in-flight commitment here would create duplicate keys.
      const barcode = commitment.barcode;
      const metadataCandidates = purchaseBarcodeMetadataCandidates(barcode);
      const profile = metadataCandidates
        .map((candidate) => planningByBarcode.get(candidate))
        .find(Boolean);
      const trackerRows = metadataCandidates.map((candidate) => tracker?.byBarcode.get(candidate));
      const trackerUsable = trackerRows.find((candidate) => candidate && !candidate.conflict);
      const purchaseLinkRow = trackerRows.find((candidate) => candidate?.supplierLinkFromTracker) ?? trackerUsable;
      const live = metadataCandidates
        .map((candidate) => liveByBarcode.get(candidate))
        .find(Boolean);
      const sourcePayload = {
        ...object(trustedPayloadRows.get(barcode)?.latestPayload),
        ...object(commitment.latestPayload),
      };
      const modelNo =
        normalizedModelNo(trackerUsable?.modelNumber, "") ||
        normalizedModelNo(profile?.modelNo, "") ||
        normalizedModelNo(sourcePayload.modelNo, "") ||
        normalizedModelNo(live?.modelNo, barcode);
      const modelName =
        text(trackerUsable?.productName) ||
        text(profile?.productName) ||
        text(sourcePayload.productName) ||
        text(live?.modelName) ||
        barcode;
      return {
        barcode,
        bundleUnit: normalizePurchaseBundleUnit(
          profile?.bundleUnit ?? sourcePayload.bundleUnit,
        ),
        bundleUnitUpdatedAt:
          text(profile?.bundleUnitUpdatedAt) ||
          text(sourcePayload.bundleUnitUpdatedAt) ||
          null,
        modelNo,
        modelName,
        productName: modelName,
        saleOption:
          text(trackerUsable?.saleOption) ||
          text(profile?.optionName) ||
          text(sourcePayload.saleOption),
        chinaOption:
          text(trackerUsable?.chinaOption) || text(sourcePayload.chinaOption),
        supplierLink: resolveDraftSupplierLink(purchaseLinkRow, sourcePayload.supplierLink),
        ...(purchaseLinkRow?.supplierLinkFromTracker ? { supplierLinkFromTracker: true } : {}),
        quantity: Math.min(
          MANUAL_QUANTITY_MAX,
          effectiveCommitmentQuantity(commitment),
        ),
        unitPriceCny: Math.min(1_000_000, decimal(sourcePayload.unitPriceCny)),
        freightGroupId: text(sourcePayload.freightGroupId).slice(0, 100),
        domesticChinaFreightCny: Math.max(
          -1_000_000,
          Math.min(1_000_000, signedDecimal(sourcePayload.domesticChinaFreightCny)),
        ),
        orderNumber: text(sourcePayload.orderNumber).slice(0, 160),
        note: text(sourcePayload.operatorNote ?? sourcePayload.note).slice(0, 300),
        stockInputMode: stockHeads.get(barcode)?.modelNo === modelNo ? "AUTO_RECEIPT" : internalChinaStockInputMode({
          sourcingConfirmed: sourcePayload.sourcingConfirmed,
          inventoryConfirmed: profile?.inventoryConfirmed,
          inventoryVerified: profile?.inventoryVerified,
          inventoryRequiresReview: profile?.inventoryRequiresReview,
          inventoryBaselineKind: profile?.inventoryBaselineKind,
          inventoryBaselineQuantity: profile?.inventoryBaselineQuantity,
        }),
      };
    },
  );

  const ordered = commitments.length > 0 && commitments.every(
    (row) =>
      row.orderedQuantity > 0 ||
      ["ORDERED", "PARTIALLY_RECEIVED", "RECEIVED"].includes(row.status),
  );
  const sourceUpdatedAt = commitments.reduce(
    (latest, row) =>
      Date.parse(row.updatedAt) > Date.parse(latest) ? row.updatedAt : latest,
    commitments[0]?.updatedAt ?? manual?.createdAt ?? new Date(0).toISOString(),
  );
  const sourceCycleMonths = [
    ...new Set(
      commitments
        .map((row) => text(object(row.latestPayload).cycleMonth))
        .filter((value) => /^20\d{2}-(0[1-9]|1[0-2])$/.test(value)),
    ),
  ];
  if (sourceCycleMonths.length > 1) {
    throw new Error("INTERNAL_CHINA_DRAFT_CYCLE_CONFLICT");
  }
  const cycleMonth =
    manual?.cycle.cycleStartDate.slice(0, 7) ?? sourceCycleMonths[0] ?? seoulCalendarMonth(sourceUpdatedAt);
  const payloadCycles = commitments
    .map((row) => object(row.latestPayload))
    .map((payload) => ({
      mode: payload.cycleMode,
      cycleKey: payload.cycleKey,
      cycleStartDate: payload.cycleStartDate,
      previousCycleStartDate: payload.previousCycleStartDate,
      revenueRangeStartDate: payload.revenueRangeStartDate,
      revenueRangeEndDate: payload.revenueRangeEndDate,
      bootstrap: payload.cycleBootstrap === true,
    }))
    .filter(isPurchaseRunCycleBasis);
  const cycleKeys = [...new Set(payloadCycles.map((row) => row.cycleKey))];
  if (cycleKeys.length > 1) throw new Error("INTERNAL_CHINA_DRAFT_RUN_CYCLE_CONFLICT");
  const purchaseRunCycle = manual?.cycle ?? (cycleKeys.length === 1
    ? payloadCycles.find((row) => row.cycleKey === cycleKeys[0]) ?? null
    : null);
  const planningFx = readConsistentPurchasePlanningFx(
    commitments.map((row) => object(row.latestPayload).planningFx),
  );

  return {
    draftId,
    cycleMonth,
    cycleMode: purchaseRunCycle ? "ON_DEMAND" : "MONTHLY_LEGACY",
    cycleKey: purchaseRunCycle?.cycleKey ?? null,
    cycleStartDate: purchaseRunCycle?.cycleStartDate || seoulDateFromTimestamp(sourceUpdatedAt),
    previousCycleStartDate: purchaseRunCycle?.previousCycleStartDate ?? null,
    revenueRangeStartDate: purchaseRunCycle?.revenueRangeStartDate ?? null,
    revenueRangeEndDate: purchaseRunCycle?.revenueRangeEndDate ?? null,
    cycleBootstrap: purchaseRunCycle?.bootstrap ?? false,
    ...(manual ? { manualRun: manual } : {}),
    status: ordered ? "ORDERED" : "DRAFT",
    exchangeRateKrwPerCny: INTERNAL_CHINA_FIXED_KRW_PER_CNY,
    internalOrderCostMultiplier: INTERNAL_CHINA_ORDER_COST_MULTIPLIER,
    paymentFeeMultiplier: INTERNAL_CHINA_PAYMENT_FEE_MULTIPLIER,
    ...(planningFx ? planningDraftRate(planningFx) : {}),
    lineCount: lines.length,
    totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
    createdFrom: "FAST_PURCHASE_RESERVED",
    sourceUpdatedAt,
    savedAt: null,
    metadataWarnings: warnings,
    lines,
    externalOrderExecuted: false,
  };
}

function editableFrom(value: unknown): Partial<EditableLine> {
  const row = object(value);
  const output: Partial<EditableLine> = {};
  if ("chinaOption" in row) {
    output.chinaOption = text(row.chinaOption).slice(0, 240);
  }
  if ("supplierLink" in row) {
    output.supplierLink = normalizeSupplierLink(row.supplierLink);
  }
  if ("unitPriceCny" in row) {
    output.unitPriceCny = Math.min(1_000_000, decimal(row.unitPriceCny));
  }
  if ("freightGroupId" in row) {
    output.freightGroupId = text(row.freightGroupId).slice(0, 100);
  }
  if ("domesticChinaFreightCny" in row) {
    output.domesticChinaFreightCny = Math.max(
      -1_000_000,
      Math.min(1_000_000, signedDecimal(row.domesticChinaFreightCny)),
    );
  }
  if ("orderNumber" in row) {
    output.orderNumber = text(row.orderNumber).slice(0, 160);
  }
  if ("note" in row) output.note = text(row.note).slice(0, 300);
  return output;
}

function mergeSavedLine(
  baseLine: InternalChinaPurchaseDraftLine,
  savedValue: unknown,
): InternalChinaPurchaseDraftLine {
  const saved = editableFrom(savedValue);
  return {
    ...baseLine,
    ...saved,
    // B-code -> 판매옵션은 상품출시/Product Master의 기준값이며 이 주문 화면에서
    // 수정하지 않는다. 중국옵션과 링크도 tracker에 값이 생기면 tracker가 우선한다.
    saleOption: baseLine.saleOption,
    chinaOption: baseLine.chinaOption || text(saved.chinaOption),
    supplierLink: baseLine.supplierLinkFromTracker
      ? baseLine.supplierLink
      : baseLine.supplierLink || text(saved.supplierLink),
  };
}

function mergeSnapshot(
  base: InternalChinaPurchaseDraft,
  snapshot: Record<string, unknown>,
  savedAt: string | null,
) {
  const savedLines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  const byBarcode = new Map(
    savedLines
      .map((value) => object(value))
      .map((row) => [normalizeBarcode(row.barcode), row] as const)
      .filter(([barcode]) => BARCODE.test(barcode)),
  );
  const lines = base.lines.map((line) => {
    const saved = byBarcode.get(line.barcode);
    return saved ? mergeSavedLine(line, saved) : line;
  });
  return {
    ...base,
    savedAt,
    lines,
  } satisfies InternalChinaPurchaseDraft;
}

export async function loadStoredInternalChinaPurchaseDraftForCost(
  draftIdInput: unknown,
): Promise<InternalChinaPurchaseDraft | null> {
  const draftId = validDraftId(draftIdInput);
  const saved = await readSavedPrep(draftId);
  if (!saved) return null;
  const snapshot = saved.snapshot;
  const sourceLines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  const lines = sourceLines
    .map((value) => object(value))
    .map((row): InternalChinaPurchaseDraftLine | null => {
      const barcode = normalizeBarcode(row.barcode);
      const quantity = integer(row.quantity);
      if (!BARCODE.test(barcode) || quantity <= 0) return null;
      return {
        barcode,
        bundleUnit: normalizePurchaseBundleUnit(row.bundleUnit),
        bundleUnitUpdatedAt: text(row.bundleUnitUpdatedAt) || null,
        modelNo: text(row.modelNo),
        modelName: text(row.modelName || row.productName) || barcode,
        productName: text(row.productName || row.modelName) || barcode,
        saleOption: text(row.saleOption),
        chinaOption: text(row.chinaOption),
        supplierLink: text(row.supplierLink),
        quantity: Math.min(MANUAL_QUANTITY_MAX, quantity),
        unitPriceCny: Math.min(1_000_000, decimal(row.unitPriceCny)),
        freightGroupId: text(row.freightGroupId).slice(0, 100),
        domesticChinaFreightCny: Math.max(
          -1_000_000,
          Math.min(1_000_000, signedDecimal(row.domesticChinaFreightCny)),
        ),
        orderNumber: text(row.orderNumber).slice(0, 160),
        note: text(row.note).slice(0, 300),
        stockInputMode:
          row.stockInputMode === "AUTO_RECEIPT" || row.stockInputMode === "AUTO_SOLD_OUT" ||
          row.stockInputMode === "AUTO_NEW_SOURCING"
            ? row.stockInputMode
            : "MANUAL",
      };
    })
    .filter((line): line is InternalChinaPurchaseDraftLine => Boolean(line));
  if (!lines.length) return null;
  const savedAt = saved.savedAt || text(snapshot.savedAt) || null;
  const sourceUpdatedAt =
    text(snapshot.sourceUpdatedAt) ||
    text(snapshot.savedAt) ||
    savedAt ||
    new Date(0).toISOString();
  const storedCycleMonth = text(snapshot.cycleMonth);
  const cycleMonth = /^20\d{2}-(0[1-9]|1[0-2])$/.test(storedCycleMonth)
    ? storedCycleMonth
    : seoulCalendarMonth(sourceUpdatedAt);
  const storedRunCycle = {
    mode: snapshot.cycleMode,
    cycleKey: snapshot.cycleKey,
    cycleStartDate: snapshot.cycleStartDate,
    previousCycleStartDate: snapshot.previousCycleStartDate,
    revenueRangeStartDate: snapshot.revenueRangeStartDate,
    revenueRangeEndDate: snapshot.revenueRangeEndDate,
    bootstrap: snapshot.cycleBootstrap === true,
  };
  const purchaseRunCycle = isPurchaseRunCycleBasis(storedRunCycle) ? storedRunCycle : null;
  const status = text(snapshot.status) === "ORDERED" ? "ORDERED" : "DRAFT";
  const planningFx = readPurchasePlanningFx(snapshot.planningFx);
  return {
    draftId,
    cycleMonth,
    cycleMode: purchaseRunCycle ? "ON_DEMAND" : "MONTHLY_LEGACY",
    cycleKey: purchaseRunCycle?.cycleKey ?? null,
    cycleStartDate: purchaseRunCycle?.cycleStartDate || seoulDateFromTimestamp(sourceUpdatedAt),
    previousCycleStartDate: purchaseRunCycle?.previousCycleStartDate ?? null,
    revenueRangeStartDate: purchaseRunCycle?.revenueRangeStartDate ?? null,
    revenueRangeEndDate: purchaseRunCycle?.revenueRangeEndDate ?? null,
    cycleBootstrap: purchaseRunCycle?.bootstrap ?? false,
    status,
    exchangeRateKrwPerCny:
      decimal(snapshot.exchangeRateKrwPerCny) || INTERNAL_CHINA_FIXED_KRW_PER_CNY,
    internalOrderCostMultiplier: status === "DRAFT"
      ? INTERNAL_CHINA_ORDER_COST_MULTIPLIER
      : decimal(snapshot.internalOrderCostMultiplier) ||
        INTERNAL_CHINA_ORDER_COST_MULTIPLIER,
    paymentFeeMultiplier: status === "DRAFT"
      ? INTERNAL_CHINA_PAYMENT_FEE_MULTIPLIER
      : decimal(snapshot.paymentFeeMultiplier) || 1,
    ...(planningFx ? planningDraftRate(planningFx) : {}),
    lineCount: lines.length,
    totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
    createdFrom: "FAST_PURCHASE_RESERVED",
    sourceUpdatedAt,
    savedAt,
    metadataWarnings: Array.isArray(snapshot.metadataWarnings)
      ? snapshot.metadataWarnings.map(text).filter(Boolean)
      : [],
    lines,
    externalOrderExecuted: false,
    actualOrderPaidKrwAtInternalFx: integer(snapshot.actualOrderPaidKrwAtInternalFx) || undefined,
  };
}

export async function loadInternalChinaPurchaseDraft(
  draftIdInput: unknown,
  options?: { ledger?: ChinaOrderLedgerRead },
) {
  const base = await buildBaseDraft(draftIdInput, options);
  const saved = await readSavedPrep(base.draftId);
  const draft = saved ? mergeSnapshot(base, saved.snapshot, saved.savedAt) : base;
  const planningFx = readConsistentPurchasePlanningFx([saved?.snapshot.planningFx, draft.planningFx]) ??
    (draft.status === "DRAFT" ? await loadPurchasePlanningFx() : null);
  return planningFx ? { ...draft, ...planningDraftRate(planningFx) } : draft;
}

function mergeInput(
  base: InternalChinaPurchaseDraft,
  input: InternalChinaPurchaseDraftInput,
) {
  const sourceLines = Array.isArray(input.lines) ? input.lines : [];
  const byBarcode = new Map(
    sourceLines
      .map((value) => [normalizeBarcode(value.barcode), value] as const)
      .filter(([barcode]) => BARCODE.test(barcode)),
  );
  const lines = base.lines.map((line) => {
    const incoming = byBarcode.get(line.barcode);
    if (!incoming) return line;
    const requestedQuantity = integer(incoming.quantity);
    if (requestedQuantity && requestedQuantity !== line.quantity) {
      throw new Error(`INTERNAL_CHINA_QUANTITY_LOCKED:${line.barcode}`);
    }
    return {
      ...line,
      ...editableFrom(incoming),
      // The sale option is always resolved from the B-code source metadata.
      saleOption: line.saleOption,
    };
  });
  return {
    ...base,
    lines,
  } satisfies InternalChinaPurchaseDraft;
}

async function storePrepSnapshot(snapshot: InternalChinaPurchaseDraft) {
  const { baseUrl, secret } = supabaseConnection();
  const now = new Date().toISOString();
  const storedSnapshot = { ...snapshot, savedAt: now };
  const response = await fetch(
    `${baseUrl}/rest/v1/commerce_operation_runs?on_conflict=source_event_id&select=source_event_id,updated_at`,
    {
      method: "POST",
      headers: {
        ...createSupabaseAdminHeaders(secret),
        Prefer: "resolution=merge-duplicates,return=representation",
      },
      body: JSON.stringify([
        {
          operation_type: INTERNAL_CHINA_PURCHASE_PREP_OPERATION_TYPE,
          status: "SUCCEEDED",
          source: PREP_SOURCE,
          source_event_id: prepSourceEventId(snapshot.draftId),
          correlation_id: correlationId(snapshot.draftId),
          actor_type: "OPS_OPERATOR",
          input_snapshot: {
            draftId: snapshot.draftId,
            exchangeRateKrwPerCny: snapshot.exchangeRateKrwPerCny,
            planningFx: snapshot.planningFx,
            internalOrderCostMultiplier: snapshot.internalOrderCostMultiplier,
            paymentFeeMultiplier: snapshot.paymentFeeMultiplier,
            lineCount: snapshot.lineCount,
            totalQuantity: snapshot.totalQuantity,
          },
          result_snapshot: {
            snapshot: storedSnapshot,
            externalOrderExecuted: false,
          },
          error_message: null,
          started_at: now,
          finished_at: now,
          updated_at: now,
        },
      ]),
      cache: "no-store",
    },
  );
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `INTERNAL_CHINA_PREP_STORE_FAILED:${response.status}:${body.slice(0, 400)}`,
    );
  }
  return storedSnapshot;
}

export async function saveInternalChinaPurchaseDraft(
  draftIdInput: unknown,
  input: InternalChinaPurchaseDraftInput,
) {
  const current = await loadInternalChinaPurchaseDraft(draftIdInput);
  if (current.status !== "DRAFT") {
    throw new Error("INTERNAL_CHINA_DRAFT_ALREADY_ORDERED");
  }
  const next = mergeInput(current, input);
  await assertPurchaseLinksAllowed(next.lines.filter((line) => line.quantity > 0).map((line) => line.supplierLink));
  const stored = await storePrepSnapshot(next);
  return { ...next, savedAt: stored.savedAt };
}

function orderedSourceEventId(draftId: string, barcode: string) {
  const digest = createHash("sha256")
    .update(`${draftId}:${barcode}:ordered-v1`)
    .digest("hex")
    .slice(0, 16);
  return `${draftId}:${barcode}:ordered:${digest}`;
}

async function storeOrderedEvents(draft: InternalChinaPurchaseDraft) {
  const commitments = await currentCommitments(draft.draftId);
  const commitmentByBarcode = new Map(
    commitments.map((row) => [row.barcode, row] as const),
  );
  const occurredAt = new Date().toISOString();
  const operations = draft.lines.map((line) => {
    const commitment = commitmentByBarcode.get(line.barcode);
    if (!commitment) {
      throw new Error(`INTERNAL_CHINA_COMMITMENT_MISSING:${line.barcode}`);
    }
    const event = normalizeChinaOrderCommitmentEvent({
      sourceSystem: commitment.sourceSystem,
      sourceLineId: commitment.sourceLineId,
      sourceRunId: draft.draftId,
      sourceEventId: orderedSourceEventId(draft.draftId, line.barcode),
      barcode: line.barcode,
      status: "ORDERED",
      orderedQuantity: line.quantity,
      occurredAt,
      note: "Ops Center 내부 중국 발주초안 · 운영자가 실제 1688 주문 완료 후 기록",
      payload: {
        modelNo: line.modelNo,
        modelName: line.modelName,
        productName: line.productName,
        saleOption: line.saleOption,
        chinaOption: line.chinaOption,
        supplierLink: line.supplierLink,
        unitPriceCny: line.unitPriceCny,
        freightGroupId: line.freightGroupId,
        domesticChinaFreightCny: line.domesticChinaFreightCny,
        exchangeRateKrwPerCny: draft.exchangeRateKrwPerCny,
        internalOrderCostMultiplier: draft.internalOrderCostMultiplier,
        paymentFeeMultiplier: draft.paymentFeeMultiplier,
        planningFx: draft.planningFx,
        orderNumber: line.orderNumber,
        operatorNote: line.note,
        externalOrderExecuted: false,
      },
    });
    return {
      operation_type: CHINA_ORDER_EVENT_OPERATION_TYPE,
      status: "SUCCEEDED",
      source: PREP_SOURCE,
      source_event_id: `china-order:${encodeURIComponent(event.sourceSystem)}:${encodeURIComponent(event.sourceEventId)}`,
      correlation_id: `china-order-line:${encodeURIComponent(event.sourceSystem)}:${encodeURIComponent(event.sourceLineId)}`,
      actor_type: "OPS_OPERATOR",
      input_snapshot: event,
      result_snapshot: {
        accepted: true,
        orderedRecorded: true,
        externalOrderExecuted: false,
        draftId: draft.draftId,
        barcode: line.barcode,
        orderedQuantity: line.quantity,
      },
      error_message: null,
      started_at: occurredAt,
      finished_at: occurredAt,
      updated_at: occurredAt,
    };
  });

  const { baseUrl, secret } = supabaseConnection();
  const response = await fetch(
    `${baseUrl}/rest/v1/commerce_operation_runs?on_conflict=source_event_id&select=source_event_id`,
    {
      method: "POST",
      headers: {
        ...createSupabaseAdminHeaders(secret),
        Prefer: "resolution=ignore-duplicates,return=representation",
      },
      body: JSON.stringify(operations),
      cache: "no-store",
    },
  );
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `INTERNAL_CHINA_ORDER_RECORD_FAILED:${response.status}:${body.slice(0, 400)}`,
    );
  }
  const inserted = body ? (JSON.parse(body) as unknown) : [];
  return { insertedCount: Array.isArray(inserted) ? inserted.length : 0 };
}

export async function markInternalChinaPurchaseDraftOrdered(
  draftIdInput: unknown,
  input: InternalChinaPurchaseDraftInput,
) {
  let draft = await loadInternalChinaPurchaseDraft(draftIdInput);
  if (draft.status === "ORDERED") {
    return { draft, duplicate: true, externalOrderExecuted: false as const };
  }
  if (draft.manualRun) {
    const { applyInternalChinaQuantityOverrides, loadInternalChinaQuantityOverrides } = await import("@/lib/internalChinaDraftQuantityOverride");
    draft = applyInternalChinaQuantityOverrides(draft, await loadInternalChinaQuantityOverrides(draft.draftId));
  }
  draft = mergeInput(draft, input);
  if (!draft.lines.length) throw new Error("INTERNAL_CHINA_ORDER_EMPTY");
  if (draft.lines.length > PURCHASE_DRAFT_EXECUTION_LINE_LIMIT) {
    throw new Error(
      `INTERNAL_CHINA_ORDER_LINE_LIMIT:${draft.lines.length}:${PURCHASE_DRAFT_EXECUTION_LINE_LIMIT}`,
    );
  }
  const issues = internalChinaOrderEvidenceIssues(draft.lines);
  if (issues.length) {
    throw new Error(
      `INTERNAL_CHINA_ORDER_REQUIRED:${issues.slice(0, 12).join(", ")}`,
    );
  }
  await storePrepSnapshot(draft);
  const stored = await storeOrderedEvents(draft);
  const orderedDraft: InternalChinaPurchaseDraft = {
    ...draft,
    status: "ORDERED",
    actualOrderPaidKrwAtInternalFx: calculateInternalChinaOrderedSpendKrw({
      lines: draft.lines,
      exchangeRateKrwPerCny: draft.exchangeRateKrwPerCny,
      paymentFeeMultiplier: draft.paymentFeeMultiplier,
    }),
    savedAt: new Date().toISOString(),
  };
  await storePrepSnapshot(orderedDraft);
  return {
    draft: orderedDraft,
    duplicate: stored.insertedCount === 0,
    externalOrderExecuted: false as const,
  };
}
