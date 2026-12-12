import { parseDispatchParts, formatDispatchParts } from "@/lib/optionFulfillment";
import { assertChangedLaunchLinks } from "@/lib/supplierPurchaseGuard";
import { policyErrorResponse } from "@/lib/supplierPurchaseRegistry";
import { after, NextRequest } from "next/server";
import { createSupabaseAdminHeaders } from "@/lib/supabase/admin";
import {
  getProductLaunchAdminConfig,
  readProductLaunchError,
  readResponseJson,
  resolveProductLaunchIdentity,
} from "@/lib/productLaunchTrackerServer";
import { reconcileProductLaunchNormalizedAfterLegacyItems } from "@/lib/productLaunchTrackerNormalizedLegacyReconcile";
import { roundUpProductLaunchPriceKrw } from "@/lib/productLaunchPricePolicy";
import {
  readProductLaunchNormalizedItem,
  readProductLaunchNormalizedItems,
  readProductLaunchNormalizedWorkspace,
} from "@/lib/productLaunchTrackerNormalizedStore";
import {
  applyProductLaunchTrackerMutation,
  summarizeProductLaunchTrackerItem,
  type ProductLaunchTrackerState,
  type ProductLaunchTrackerSummary,
} from "@/lib/productLaunchTrackerOptimized";
import { PATCH as legacyPatch } from "../optimized/route";

const ITEM_TABLE = "product_launch_items";
const OPTION_TABLE = "product_launch_options";
const WORKSPACE_TABLE = "product_launch_workspaces";

export const maxDuration = 300;

type UnknownRecord = Record<string, unknown>;
type Config = { supabaseUrl: string; secretKey: string };
type Identity = { userId: string; email: string };

export async function GET(request: NextRequest) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });
  const config = getProductLaunchAdminConfig();
  if (!config.ok) return Response.json(config.body, { status: config.status });

  if (request.nextUrl.searchParams.get("mode") === "items-direct") {
    const itemIds = request.nextUrl.searchParams.getAll("id").map(text);
    if (
      !itemIds.length || itemIds.length > 100 ||
      itemIds.some((id) => !id) || new Set(itemIds).size !== itemIds.length
    ) {
      return Response.json(
        {
          ok: false,
          code: "PRODUCT_LAUNCH_TRACKER_ITEM_IDS_INVALID",
          message: "서로 다른 상품 ID를 1~100개 지정해 주세요.",
        },
        { status: 400 },
      );
    }
    const items = await readProductLaunchNormalizedItems(config.value, identity.value.userId, itemIds);
    if (items.length !== itemIds.length) {
      return Response.json(
        {
          ok: false,
          code: "PRODUCT_LAUNCH_TRACKER_ITEMS_NOT_FOUND",
          message: "정규화 상품 상세에서 일부 상품을 찾지 못했습니다.",
        },
        { status: 404 },
      );
    }
    return Response.json({ ok: true, items, itemSource: "normalized-direct" });
  }

  const itemId = text(request.nextUrl.searchParams.get("id"));
  if (!itemId) {
    return Response.json(
      {
        ok: false,
        code: "PRODUCT_LAUNCH_TRACKER_ITEM_ID_REQUIRED",
        message: "불러올 상품 ID가 필요합니다.",
      },
      { status: 400 },
    );
  }

  const [item, workspace] = await Promise.all([
    readProductLaunchNormalizedItem(config.value, identity.value.userId, itemId),
    readProductLaunchNormalizedWorkspace(config.value, identity.value.userId),
  ]);
  if (!item) {
    return Response.json(
      {
        ok: false,
        code: "PRODUCT_LAUNCH_TRACKER_ITEM_NOT_FOUND",
        message: "상품 기록을 찾지 못했습니다.",
      },
      { status: 404 },
    );
  }

  return Response.json({
    ok: true,
    stateExists: true,
    item,
    policy: isRecord(workspace?.policy) ? workspace?.policy : null,
    updatedAt: text(asRecord(item).updatedAt) || null,
    schemaVersion: numberOrNull(workspace?.schema_version),
    itemSource: "normalized-direct",
  });
}

export async function PATCH(request: NextRequest) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });
  const config = getProductLaunchAdminConfig();
  if (!config.ok) return Response.json(config.body, { status: config.status });

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return Response.json(
      {
        ok: false,
        code: "INVALID_PRODUCT_LAUNCH_TRACKER_MUTATION",
        message: "변경 요청 JSON이 올바르지 않습니다.",
      },
      { status: 400 },
    );
  }
  const legacyRequest = new NextRequest(request.url, {
    method: "PATCH",
    headers: new Headers(request.headers),
    body: JSON.stringify(input),
  });

  const inputRecord = asRecord(input);
  if (text(inputRecord.operation) !== "patch_item") {
    return Response.json(
      {
        ok: false,
        code: "PRODUCT_LAUNCH_DIRECT_ITEM_OPERATION_REQUIRED",
        message: "독립 편집기는 상품 1건 수정만 지원합니다.",
      },
      { status: 400 },
    );
  }

  const itemId = text(inputRecord.itemId);
  if (!itemId) {
    return Response.json(
      {
        ok: false,
        code: "PRODUCT_LAUNCH_TRACKER_ITEM_ID_REQUIRED",
        message: "수정할 상품 ID가 필요합니다.",
      },
      { status: 400 },
    );
  }

  const current = await readProductLaunchNormalizedItem(
    config.value,
    identity.value.userId,
    itemId,
  );
  if (!current) {
    return Response.json(
      {
        ok: false,
        code: "PRODUCT_LAUNCH_TRACKER_ITEM_NOT_FOUND",
        message: "수정할 상품을 찾지 못했습니다.",
      },
      { status: 404 },
    );
  }

  try {
    const beforeSummary = summarizeProductLaunchTrackerItem(asRecord(current));
    const mutation = applyProductLaunchTrackerMutation(
      {
        schemaVersion: 3,
        items: [current],
      } as ProductLaunchTrackerState,
      input,
    );
    const next = Array.isArray(mutation.state.items)
      ? mutation.state.items.find(
          (candidate) => isRecord(candidate) && text(candidate.id) === itemId,
        )
      : null;
    if (!isRecord(next)) throw new Error("저장할 상품 데이터를 만들지 못했습니다.");

    for (const option of itemOptions(next)) {
      if (option.dispatchParts != null) parseDispatchParts(formatDispatchParts(option.dispatchParts));
    }
    await assertChangedLaunchLinks([current], [next]);
    const afterSummary = summarizeProductLaunchTrackerItem(next);
    const bCodeChange = detectExistingBCodeChange(asRecord(current), next);
    await applyCanonicalBCodeChange(inputRecord, bCodeChange);
    await writeNormalizedItem(config.value, identity.value, next, afterSummary);
    const linkUsage = Object.hasOwn(asRecord(inputRecord.patch), "chinaLinkUsage")
      ? afterSummary?.chinaLinkUsage
      : undefined;
    // The purchase-draft reader uses the legacy tracker state. Confirm both stores
    // before returning success when explicitly saving a link used by that reader.
    if (linkUsage) {
      await mirrorToLegacy(legacyRequest, config.value, identity.value, itemId, linkUsage);
    }

    after(async () => {
      await Promise.allSettled([
        refreshWorkspaceRollup(
          config.value,
          identity.value.userId,
          beforeSummary,
          afterSummary,
        ),
        ...(!linkUsage ? [mirrorToLegacy(
          legacyRequest,
          config.value,
          identity.value,
          itemId,
        )] : []),
      ]);
    });

    return Response.json({
      ok: true,
      updatedAt: text(next.updatedAt) || new Date().toISOString(),
      changedIds: [itemId],
      items: [stripSearchText(afterSummary)],
      normalizedDirect: true,
      legacyMirrorQueued: !linkUsage,
      canonicalBCodeChanged: Boolean(bCodeChange),
    });
  } catch (error) {
    const denied = policyErrorResponse(error);
    if (denied) return denied;
    return Response.json(
      {
        ok: false,
        code: "PRODUCT_LAUNCH_DIRECT_ITEM_SAVE_FAILED",
        message:
          error instanceof Error
            ? error.message
            : "상품 1건을 정규화 DB에 저장하지 못했습니다.",
      },
      { status: 503 },
    );
  }
}

type ExistingBCodeChange = {
  optionBarcodeNo: string;
  previousBarcode: string;
  currentBarcode: string;
  optionName: string;
  modelNumber: string;
};

function normalizedBCode(value: unknown) {
  return text(value).normalize("NFKC").replace(/\s+/g, "").toUpperCase();
}

function itemOptions(item: UnknownRecord) {
  return Array.isArray(item.orderOptions) ? item.orderOptions.filter(isRecord) : [];
}

function detectExistingBCodeChange(current: UnknownRecord, next: UnknownRecord) {
  const beforeByOptionBarcode = new Map(
    itemOptions(current)
      .map((option) => [text(option.optionBarcodeNo), option] as const)
      .filter(([optionBarcodeNo]) => /^\d{12}$/.test(optionBarcodeNo)),
  );
  const changes = itemOptions(next).flatMap((option): ExistingBCodeChange[] => {
    const optionBarcodeNo = text(option.optionBarcodeNo);
    if (!/^\d{12}$/.test(optionBarcodeNo)) return [];
    const before = beforeByOptionBarcode.get(optionBarcodeNo);
    if (!before) return [];
    const previousBarcode = normalizedBCode(before.barcode);
    const currentBarcode = normalizedBCode(option.barcode);
    if (previousBarcode === currentBarcode) return [];
    return [{
      optionBarcodeNo,
      previousBarcode,
      currentBarcode,
      optionName: text(option.saleOption ?? option.optionName),
      modelNumber: text(next.modelNumber).toUpperCase(),
    }];
  });
  if (changes.length > 1) throw new Error("BCODE_CHANGE_SERIALIZATION_REQUIRED");
  return changes[0] ?? null;
}

async function applyCanonicalBCodeChange(input: UnknownRecord, detected: ExistingBCodeChange | null) {
  const supplied = asRecord(input.bCodeChange);
  if (!detected) {
    if (Object.keys(supplied).length) throw new Error("BCODE_CHANGE_INTENT_MISMATCH");
    return;
  }
  if (!/^B[A-Z]{2}\d+-\d+$/.test(detected.currentBarcode)) {
    throw new Error("BCODE_REQUIRED_OR_INVALID");
  }
  const requestId = text(supplied.requestId);
  const physicalPlacementConfirmed = supplied.physicalPlacementConfirmed === true;
  const sourceEmptyConfirmed = supplied.sourceEmptyConfirmed === true;
  const releaseSource = supplied.releaseSource === true;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
    || text(supplied.optionBarcodeNo) !== detected.optionBarcodeNo
    || normalizedBCode(supplied.previousBarcode) !== detected.previousBarcode
    || normalizedBCode(supplied.currentBarcode) !== detected.currentBarcode
    || !physicalPlacementConfirmed
    || (Boolean(detected.previousBarcode) && (!sourceEmptyConfirmed || !releaseSource))
  ) {
    throw new Error("BCODE_PHYSICAL_CONFIRMATION_REQUIRED");
  }

  const secret = process.env.PRODUCT_MASTER_INTEGRATION_SECRET?.trim();
  const baseUrl = (process.env.PRODUCT_MASTER_BASE_URL?.trim() || "https://commerce-os-product-master.vercel.app").replace(/\/$/, "");
  if (!secret) throw new Error("PRODUCT_MASTER_INTEGRATION_SECRET_REQUIRED");
  if (!/^https:\/\//.test(baseUrl)) throw new Error("PRODUCT_MASTER_BASE_URL_INVALID");

  const response = await fetch(`${baseUrl}/api/integrations/location-changes`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-commerce-os-integration-secret": secret,
    },
    body: JSON.stringify({
      events: [{
        eventId: `ops-product-launch-ui:${requestId}`,
        previousBarcode: detected.previousBarcode || null,
        currentBarcode: detected.currentBarcode,
        changedAt: new Date().toISOString(),
        source: "ops_product_launch_ui",
        modelNumber: detected.modelNumber,
        optionName: detected.optionName,
        optionBarcodeNo: detected.optionBarcodeNo,
        releaseSource: Boolean(detected.previousBarcode),
        physicalPlacementConfirmed: true,
      }],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(240_000),
  });
  const body = await response.json().catch(() => ({})) as UnknownRecord;
  const result = Array.isArray(body.results) ? asRecord(body.results[0]) : {};
  if (
    !response.ok
    || body.ok !== true
    || text(result.optionBarcodeNo) !== detected.optionBarcodeNo
    || normalizedBCode(result.barcode) !== detected.currentBarcode
  ) {
    throw new Error(`CANONICAL_BCODE_CHANGE_FAILED:${text(body.message) || text(body.error) || response.status}`);
  }
}

async function writeNormalizedItem(
  config: Config,
  identity: Identity,
  item: UnknownRecord,
  summary: ProductLaunchTrackerSummary,
) {
  const now = new Date().toISOString();
  const updatedAt = text(item.updatedAt) || now;
  const itemPayload = cloneRecord(item);
  delete itemPayload.orderOptions;
  delete itemPayload.options;
  const summaryPayload = stripSearchText(summary);
  const assignees = uniqueStrings(
    Object.values(summary.stages).map((stage) => stage.assignee),
  );
  const orderOptions = Array.isArray(item.orderOptions)
    ? item.orderOptions.filter(isRecord)
    : [];

  const itemRow: UnknownRecord = {
    owner_id: identity.userId,
    item_id: summary.id,
    tracker_row_number: summary.trackerRowNumber,
    work_batch: summary.workBatch,
    warehouse_location: summary.warehouseLocation,
    barcode: summary.barcode,
    model_number: summary.modelNumber,
    product_name: summary.productName,
    shopling_category: summary.shoplingCategory,
    self_code_base: summary.selfCodeBase,
    overall_status: summary.overallStatus,
    next_stage: summary.nextStage,
    completed_stage_count: summary.progress.completed,
    readiness_ready: summary.readiness.ready,
    readiness_error_count: summary.readiness.errorCount,
    readiness_warning_count: summary.readiness.warningCount,
    detail_page_status: stageStatus(summary, "detailPage"),
    price_keyword_status: stageStatus(summary, "priceKeyword"),
    shopling_upload_status: stageStatus(summary, "shoplingUpload"),
    market_registration_status: stageStatus(summary, "marketRegistration"),
    order_mapping_status: stageStatus(summary, "orderMapping"),
    inventory_reflection_status: stageStatus(summary, "inventoryReflection"),
    assignees,
    option_labels: summary.optionLabels,
    option_barcodes: summary.optionLocations.map((entry) => entry.barcode).filter(Boolean),
    option_barcode_nos: orderOptions
      .map((option) => text(option.optionBarcodeNo))
      .filter(Boolean),
    option_sort_text: summary.optionLabels.join(", "),
    search_text: summary.searchText,
    archived_at: summary.archivedAt,
    migration_review: summary.migrationReview,
    summary_payload: summaryPayload,
    item_payload: itemPayload,
    updated_at: updatedAt,
    updated_by: text(item.updatedBy),
    created_at: text(item.createdAt) || updatedAt,
  };

  await upsertRows(config, ITEM_TABLE, [itemRow], "owner_id,item_id");

  const optionRows = orderOptions.map((option, optionIndex) => {
    const optionId = text(option.id) || `option-${optionIndex + 1}`;
    const baseSalePriceKrw = roundUpProductLaunchPriceKrw(option.baseSalePriceKrw);
    const optionPayload = cloneRecord(option);
    optionPayload.baseSalePriceKrw = baseSalePriceKrw;
    return {
      owner_id: identity.userId,
      item_id: summary.id,
      option_id: optionId,
      option_index: optionIndex,
      option_name: text(option.optionName) || "옵션",
      sale_option: text(option.saleOption ?? option.value),
      china_option: text(option.chinaOption),
      barcode: text(option.barcode),
      base_sale_price_krw: baseSalePriceKrw,
      unit_cost_krw: nonNegativeInteger(option.unitCostKrw),
      source_order_item_id:
        option.sourceOrderItemId === null || option.sourceOrderItemId === undefined
          ? null
          : text(option.sourceOrderItemId),
      option_payload: optionPayload,
      updated_at: updatedAt,
      option_barcode_no: text(option.optionBarcodeNo),
      option_barcode_identity_key: text(option.optionBarcodeIdentityKey),
    } satisfies UnknownRecord;
  });

  if (optionRows.length) {
    await upsertRows(
      config,
      OPTION_TABLE,
      optionRows,
      "owner_id,item_id,option_id",
    );
  }
  await removeStaleOptions(
    config,
    identity.userId,
    summary.id,
    new Set(optionRows.map((row) => text(row.option_id))),
  );
}

async function refreshWorkspaceRollup(
  config: Config,
  ownerId: string,
  beforeSummary: ProductLaunchTrackerSummary,
  afterSummary: ProductLaunchTrackerSummary,
) {
  try {
    const workspace = await readProductLaunchNormalizedWorkspace(config, ownerId);
    if (!workspace) return;
    const counts = applyCountDelta(asRecord(workspace.counts), beforeSummary, afterSummary);
    const filterOptions = asRecord(workspace.filter_options);
    const batches = uniqueStrings([
      ...(Array.isArray(filterOptions.batches) ? filterOptions.batches : []),
      afterSummary.workBatch,
    ]).sort(localeCompare);
    const assignees = uniqueStrings([
      ...(Array.isArray(filterOptions.assignees) ? filterOptions.assignees : []),
      ...Object.values(afterSummary.stages).map((stage) => stage.assignee),
    ]).sort(localeCompare);
    const params = new URLSearchParams({ owner_id: `eq.${ownerId}` });
    const response = await fetch(
      `${config.supabaseUrl}/rest/v1/${WORKSPACE_TABLE}?${params.toString()}`,
      {
        method: "PATCH",
        headers: {
          ...createSupabaseAdminHeaders(config.secretKey),
          Prefer: "return=minimal",
        },
        body: JSON.stringify({
          counts,
          filter_options: { batches, assignees },
          updated_at: new Date().toISOString(),
        }),
        cache: "no-store",
      },
    );
    if (!response.ok) {
      const body = await readResponseJson(response);
      throw new Error(readProductLaunchError(body, response.status));
    }
  } catch (error) {
    console.error("[product-launch-direct-item] workspace rollup refresh failed", error);
  }
}

async function mirrorToLegacy(
  request: NextRequest,
  config: Config,
  identity: Identity,
  itemId: string,
  expectedLinkUsage?: ProductLaunchTrackerSummary["chinaLinkUsage"],
) {
  try {
    const response = await legacyPatch(request);
    if (!response.ok) {
      const body = await response.clone().json().catch(() => null as unknown);
      if (expectedLinkUsage) throw new Error("발주용 링크 저장 확인에 실패했습니다. 다시 저장해 주세요.");
      console.error("[product-launch-direct-item] legacy mirror failed", body);
      return;
    }
    if (expectedLinkUsage) {
      const body = asRecord(await response.json());
      const result = Array.isArray(body.items)
        ? body.items.find((item) => text(asRecord(item).id) === itemId)
        : null;
      if (JSON.stringify(asRecord(result).chinaLinkUsage) !== JSON.stringify(expectedLinkUsage)) {
        throw new Error("발주초안에서 읽는 링크가 저장한 값과 일치하지 않습니다.");
      }
    }
    await reconcileProductLaunchNormalizedAfterLegacyItems(
      config,
      identity,
      [itemId],
    );
  } catch (error) {
    if (expectedLinkUsage) throw error;
    console.error("[product-launch-direct-item] legacy mirror failed", error);
  }
}

function applyCountDelta(
  current: UnknownRecord,
  before: ProductLaunchTrackerSummary,
  after: ProductLaunchTrackerSummary,
) {
  const next: Record<string, number> = {
    전체: nonNegativeInteger(current["전체"]),
    "등록 준비": nonNegativeInteger(current["등록 준비"]),
    "SEO 제외": nonNegativeInteger(current["SEO 제외"]),
    "진행 중": nonNegativeInteger(current["진행 중"]),
    보류: nonNegativeInteger(current["보류"]),
    완료: nonNegativeInteger(current["완료"]),
  };
  for (const key of Object.keys(next)) {
    next[key] = Math.max(
      0,
      next[key] - summaryCountContribution(before, key) + summaryCountContribution(after, key),
    );
  }
  return next;
}

function summaryCountContribution(summary: ProductLaunchTrackerSummary, key: string) {
  if (summary.archivedAt) return 0;
  if (key === "전체") return 1;
  if (key === "등록 준비") {
    return !summary.seoExclusion.excluded && summary.readiness.ready ? 1 : 0;
  }
  if (key === "SEO 제외") return summary.seoExclusion.excluded ? 1 : 0;
  if (key === "진행 중") return summary.overallStatus === "진행 중" ? 1 : 0;
  if (key === "보류") return summary.overallStatus === "보류" ? 1 : 0;
  if (key === "완료") return summary.overallStatus === "완료" ? 1 : 0;
  return 0;
}

async function upsertRows(
  config: Config,
  table: string,
  rows: UnknownRecord[],
  conflict: string,
) {
  if (!rows.length) return;
  const params = new URLSearchParams({ on_conflict: conflict });
  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${table}?${params.toString()}`,
    {
      method: "POST",
      headers: {
        ...createSupabaseAdminHeaders(config.secretKey),
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(rows),
      cache: "no-store",
    },
  );
  if (!response.ok) {
    const body = await readResponseJson(response);
    throw new Error(readProductLaunchError(body, response.status));
  }
}

async function removeStaleOptions(
  config: Config,
  ownerId: string,
  itemId: string,
  keepIds: Set<string>,
) {
  const params = new URLSearchParams({
    select: "option_id",
    owner_id: `eq.${ownerId}`,
    item_id: `eq.${itemId}`,
  });
  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${OPTION_TABLE}?${params.toString()}`,
    {
      headers: createSupabaseAdminHeaders(config.secretKey),
      cache: "no-store",
    },
  );
  const body = await readResponseJson(response);
  if (!response.ok) throw new Error(readProductLaunchError(body, response.status));
  const staleIds = (Array.isArray(body) ? body : [])
    .map((row) => text(asRecord(row).option_id))
    .filter((id) => id && !keepIds.has(id));
  await Promise.all(staleIds.map((optionId) => deleteOption(config, ownerId, itemId, optionId)));
}

async function deleteOption(
  config: Config,
  ownerId: string,
  itemId: string,
  optionId: string,
) {
  const params = new URLSearchParams({
    owner_id: `eq.${ownerId}`,
    item_id: `eq.${itemId}`,
    option_id: `eq.${optionId}`,
  });
  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${OPTION_TABLE}?${params.toString()}`,
    {
      method: "DELETE",
      headers: createSupabaseAdminHeaders(config.secretKey),
      cache: "no-store",
    },
  );
  if (!response.ok) {
    const body = await readResponseJson(response);
    throw new Error(readProductLaunchError(body, response.status));
  }
}

function stageStatus(summary: ProductLaunchTrackerSummary, key: string) {
  return text(summary.stages[key]?.status) || "미시작";
}

function stripSearchText(summary: ProductLaunchTrackerSummary) {
  const { searchText: _searchText, ...safeSummary } = summary;
  return safeSummary;
}

function cloneRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? structuredClone(value) : {};
}

function uniqueStrings(value: unknown) {
  const source = Array.isArray(value) ? value : [value];
  return [
    ...new Set(
      source
        .map(text)
        .filter(Boolean),
    ),
  ];
}

function nonNegativeInteger(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function numberOrNull(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function localeCompare(left: string, right: string) {
  return left.localeCompare(right, "ko-KR", { numeric: true, sensitivity: "base" });
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

function asRecord(value: unknown): UnknownRecord {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
