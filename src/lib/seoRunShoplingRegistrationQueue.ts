import { EXPECTED_MALL_TITLE_COUNT, hasCurrentMallTitleTargets } from "@/lib/productGroupMarketRegistry";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminHeaders } from "@/lib/supabase/admin";
import { reconcileProductLaunchNormalizedAfterLegacyItems } from "@/lib/productLaunchTrackerNormalizedLegacyReconcile";
import { recoverProductLaunchOrderOptionsFromSuccessfulUpload } from "@/lib/productLaunchShoplingHistoricalOptionRecovery";
import {
  needsShoplingSelfCodeRotation,
  rotateShoplingSelfCodeForRetry,
} from "@/lib/productLaunchShoplingRetry";
import { withSavedLaunchDispatch } from "./launchDispatchEvidence";
import { requireDispatchParts } from "@/lib/optionFulfillment";
import { loadFixedRegistrationCosts } from "@/lib/fixedRegistrationCosts";
import { buildProductLaunchShoplingPayload } from "@/lib/productLaunchTrackerShopling";
import {
  applyProductLaunchStockAvailability,
  buildProductLaunchStockStatusIndex,
  classifyProductLaunchStockAvailability,
  loadProductLaunchShoplingStockSnapshot,
  productLaunchStockBlockReason,
} from "@/lib/productLaunchStockAvailability";
import {
  getProductLaunchAdminConfig,
  readProductLaunchState,
  readProductLaunchStorageJson,
  writeProductLaunchState,
  type ProductLaunchAdminConfig,
  type ProductLaunchIdentity,
} from "@/lib/productLaunchTrackerServer";

const SEO_RUN_TABLE = "seo_run_jobs";
const UPLOAD_JOB_TABLE = "product_launch_upload_jobs";
const DEFAULT_MAX_STARTS = 5;
const DEFAULT_MAX_MONITORS = 100;
const MAX_TRANSIENT_RETRIES = 3;

const CHANNEL_SUFFIX: Record<string, string> = {
  wholesale1: "a",
  wholesale2: "b",
  wholesale3: "c",
  wholesale4: "d",
  retail1: "e",
  retail2: "f",
};

type UnknownRecord = Record<string, unknown>;

type RegistrationRun = {
  run_id: string;
  owner_id: string;
  owner_email: string;
  launch_item_id: string;
  model_number: string;
  input_payload: UnknownRecord;
  result_payload: UnknownRecord;
  registration_status: string;
  registration_job_id: string;
  registration_request_id: string;
  registration_payload: UnknownRecord;
  run_created_at: string;
  updated_at: string;
};

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function array(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

function numeric(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function normalizeCode(value: unknown) {
  return text(value).normalize("NFKC").toUpperCase().replace(/\s+/g, "");
}

function itemGoodsKeys(item: UnknownRecord) {
  return Object.values(record(item.shoplingProducts))
    .map((value) => text(record(value).goodsKey))
    .filter(Boolean);
}

function nextSelfCode() {
  return `PLR${randomUUID().replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 10)}`.slice(
    0,
    54,
  );
}

function normalizeSeoFinal(value: unknown) {
  const root = record(value);
  const source = record(root.seoFinal || record(root.result).seoFinal);
  const searchKeywords = array(source.searchKeywords).map(text).filter(Boolean);
  const mallTitles = array(source.mallTitles)
    .map(record)
    .map((row) => ({
      productGroup: text(row.productGroup),
      marketName: text(row.marketName),
      mallKey: text(row.mallKey),
      accountIdLabel: text(row.accountIdLabel),
      title: text(row.title),
    }))
    .filter((row) => row.title);
  if (searchKeywords.length !== 10 || !hasCurrentMallTitleTargets(mallTitles)) {
    return null;
  }
  return {
    productName: text(source.productName),
    groupProductNames: record(source.groupProductNames),
    searchKeywords,
    searchLine: text(source.searchLine) || searchKeywords.join(","),
    source: text(source.source),
    sourceUrl: text(source.sourceUrl),
    offerId: text(source.offerId),
    generatedAt: text(source.generatedAt),
    mallTitles,
  };
}

function postgrestIn(values: string[]) {
  return values
    .map((value) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`)
    .join(",");
}

function selfCodeBaseFromPayload(payloadInput: unknown) {
  const channels = array(record(payloadInput).channels).map(record);
  if (channels.length !== 6) return "";
  const seen = new Set<string>();
  const bases = new Set<string>();
  for (const channel of channels) {
    const key = text(channel.key);
    const suffix = CHANNEL_SUFFIX[key];
    const code = normalizeCode(channel.ptnGoodsCd ?? channel.ptn_goods_cd);
    if (!suffix || !code || seen.has(key)) return "";
    seen.add(key);
    if (!code.toLowerCase().endsWith(suffix)) return "";
    bases.add(code.slice(0, -1));
  }
  return seen.size === 6 && bases.size === 1 ? [...bases][0] : "";
}

function isTransientRegistrationError(messageInput: unknown) {
  const message = text(messageInput).toLowerCase();
  return [
    "aborted",
    "aborterror",
    "timeout",
    "timed out",
    "fetch failed",
    "network",
    "pgrst002",
    "schema cache",
    "http 500",
    "http 502",
    "http 503",
    "http 504",
  ].some((token) => message.includes(token));
}

async function readRegistrationRuns(config: ProductLaunchAdminConfig) {
  const params = new URLSearchParams({
    select:
      "run_id,owner_id,owner_email,launch_item_id,model_number,input_payload,result_payload,registration_status,registration_job_id,registration_request_id,registration_payload,run_created_at,updated_at",
    status: "eq.ready",
    archived_at: "is.null",
    registration_status: "in.(queued,running,submitting)",
    order: "run_created_at.asc,created_at.asc",
    limit: "500",
  });
  const { body } = await readProductLaunchStorageJson(
    `${config.supabaseUrl}/rest/v1/${SEO_RUN_TABLE}?${params.toString()}`,
    {
      headers: createSupabaseAdminHeaders(config.secretKey),
      cache: "no-store",
    },
  );
  return (Array.isArray(body) ? body : []).map((value) => {
    const row = record(value);
    return {
      run_id: text(row.run_id),
      owner_id: text(row.owner_id),
      owner_email: text(row.owner_email),
      launch_item_id: text(row.launch_item_id),
      model_number: text(row.model_number),
      result_payload: record(row.result_payload),
      input_payload: record(row.input_payload),
      registration_status: text(row.registration_status),
      registration_job_id: text(row.registration_job_id),
      registration_request_id: text(row.registration_request_id),
      registration_payload: record(row.registration_payload),
      run_created_at: text(row.run_created_at),
      updated_at: text(row.updated_at),
    } as RegistrationRun;
  });
}

async function patchRun(
  config: ProductLaunchAdminConfig,
  runId: string,
  patch: UnknownRecord,
) {
  const params = new URLSearchParams({
    run_id: "eq." + runId, archived_at: "is.null",
    registration_status: "in.(submitting,queued,running)",
  });
  await readProductLaunchStorageJson(
    `${config.supabaseUrl}/rest/v1/${SEO_RUN_TABLE}?${params.toString()}`,
    {
      method: "PATCH",
      headers: {
        ...createSupabaseAdminHeaders(config.secretKey),
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
      cache: "no-store",
    },
  );
}

// The scheduler and the on-demand worker can read the same snapshot. Claim
// exactly that version before touching the shared launch card or any upload.
async function claimStart(
  config: ProductLaunchAdminConfig,
  run: RegistrationRun,
  payload: UnknownRecord,
) {
  const params = new URLSearchParams({
    select: "run_id",
    owner_id: "eq." + run.owner_id,
    run_id: "eq." + run.run_id,
    launch_item_id: "eq." + run.launch_item_id,
    status: "eq.ready",
    archived_at: "is.null",
    registration_status: "eq." + run.registration_status,
    registration_job_id: "eq.",
    updated_at: "eq." + run.updated_at,
  });
  const { body } = await readProductLaunchStorageJson(
    config.supabaseUrl + "/rest/v1/" + SEO_RUN_TABLE + "?" + params,
    {
      method: "PATCH",
      headers: { ...createSupabaseAdminHeaders(config.secretKey), Prefer: "return=representation" },
      body: JSON.stringify({
        registration_status: "submitting",
        registration_payload: payload,
        updated_at: new Date().toISOString(),
      }),
      cache: "no-store",
    },
  );
  return Array.isArray(body) && body.length === 1 && record(body[0]).run_id === run.run_id;
}

async function readUploadJobsByIds(config: ProductLaunchAdminConfig, ids: string[]) {
  const unique = [...new Set(ids.map(text).filter(Boolean))].slice(0, 200);
  if (!unique.length) return [];
  const params = new URLSearchParams({
    select: "id,request_id,status,error_message,result,updated_at,completed_at",
    id: `in.(${postgrestIn(unique)})`,
    limit: String(unique.length),
  });
  const { body } = await readProductLaunchStorageJson(
    `${config.supabaseUrl}/rest/v1/${UPLOAD_JOB_TABLE}?${params.toString()}`,
    {
      headers: createSupabaseAdminHeaders(config.secretKey),
      cache: "no-store",
    },
  );
  return (Array.isArray(body) ? body : []).map(record);
}

async function readRecentUploadJobs(
  config: ProductLaunchAdminConfig,
  launchItemId: string,
  ownerId: string,
) {
  const params = new URLSearchParams({
    owner_id: "eq." + ownerId,
    select:
      "id,launch_item_id,request_id,status,payload,result,error_message,created_at,updated_at,completed_at",
    launch_item_id: `eq.${launchItemId}`,
    order: "created_at.desc",
    limit: "30",
  });
  const { body } = await readProductLaunchStorageJson(
    `${config.supabaseUrl}/rest/v1/${UPLOAD_JOB_TABLE}?${params.toString()}`,
    {
      headers: createSupabaseAdminHeaders(config.secretKey),
      cache: "no-store",
    },
  );
  return (Array.isArray(body) ? body : []).map(record);
}

async function persistPreparedItem(
  config: ProductLaunchAdminConfig,
  identity: ProductLaunchIdentity,
  state: UnknownRecord,
  items: UnknownRecord[],
  itemIndex: number,
  item: UnknownRecord,
) {
  const now = new Date().toISOString();
  item.updatedAt = now;
  item.updatedBy = "SEO RUN 서버 Shopling 등록큐";
  items[itemIndex] = item;
  state.items = items;
  state.savedAt = now;
  await writeProductLaunchState(config, identity, state);
  await reconcileProductLaunchNormalizedAfterLegacyItems(config, identity, [text(item.id)]);
}

async function insertUploadJob(
  config: ProductLaunchAdminConfig,
  row: UnknownRecord,
) {
  const { body } = await readProductLaunchStorageJson(
    `${config.supabaseUrl}/rest/v1/${UPLOAD_JOB_TABLE}`,
    {
      method: "POST",
      headers: {
        ...createSupabaseAdminHeaders(config.secretKey),
        Prefer: "return=representation",
      },
      body: JSON.stringify(row),
      cache: "no-store",
    },
    { attempts: 1 },
  );
  return Array.isArray(body) ? record(body[0]) : record(body);
}

async function markUploadJobFailed(
  config: ProductLaunchAdminConfig,
  jobId: string,
  message: string,
) {
  const now = new Date().toISOString();
  const params = new URLSearchParams({ id: "eq." + jobId, status: "eq.queued" });
  await readProductLaunchStorageJson(
    `${config.supabaseUrl}/rest/v1/${UPLOAD_JOB_TABLE}?${params.toString()}`,
    {
      method: "PATCH",
      headers: {
        ...createSupabaseAdminHeaders(config.secretKey),
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        status: "failed",
        error_message: message,
        updated_at: now,
        completed_at: now,
      }),
      cache: "no-store",
    },
  ).catch(() => null);
}

class DispatchRejected extends Error {}

async function dispatchLaunchWorkflow(jobId: string, requestId: string) {
  const repo = process.env.SHOPLING_UPLOAD_REPO?.trim();
  const workflow =
    process.env.SHOPLING_LAUNCH_UPLOAD_WORKFLOW?.trim() ||
    "shopling-product-launch-upload.yml";
  const ref = process.env.SHOPLING_UPLOAD_REF?.trim() || "main";
  const token = process.env.GITHUB_ACTIONS_TOKEN?.trim();
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo) || !token) {
    throw new DispatchRejected("SHOPLING_UPLOAD_REPO와 GITHUB_ACTIONS_TOKEN 환경변수가 필요합니다.");
  }
  const response = await fetch(
    `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ref,
        inputs: { job_id: jobId, request_id: requestId },
      }),
      cache: "no-store",
    },
  );
  if (![200, 204].includes(response.status)) {
    const message = "GitHub Actions 실행 응답을 확인하세요. HTTP " + response.status;
    if ([400, 401, 403, 404, 422].includes(response.status)) throw new DispatchRejected(message);
    throw new Error(message);
  }
}

async function startRegistrationRun(
  config: ProductLaunchAdminConfig,
  run: RegistrationRun,
) {
  const now = new Date().toISOString();
  const currentPayload = record(run.registration_payload);
  let latestPayload: UnknownRecord = {
    ...currentPayload,
    error: "",
    serverQueue: true,
    serverSubmittingAt: now,
  };
  const retryCount = Math.max(0, Math.floor(numeric(currentPayload.retryCount)));
  const nextRetryAt = Date.parse(text(currentPayload.nextRetryAt));
  if (Number.isFinite(nextRetryAt) && nextRetryAt > Date.now()) {
    return { started: false, deferred: true };
  }

  if (!await claimStart(config, run, latestPayload)) return { started: false, deferred: true };

  try {
    const stateRow = await readProductLaunchState(config, run.owner_id);
    const state = record(stateRow?.state_payload);
    const items = array(state.items).map(record);
    const itemIndex = items.findIndex((item) => text(item.id) === run.launch_item_id);
    if (itemIndex < 0) throw new Error("서버 저장본에서 출시 상품을 찾지 못했습니다.");

    const seoFinal = normalizeSeoFinal(run.result_payload);
    if (!seoFinal) throw new Error(`${run.model_number}: FINAL RESULT 10개/${EXPECTED_MALL_TITLE_COUNT}개가 완성되지 않았습니다.`);

    let item = await withSavedLaunchDispatch({ ...items[itemIndex] },run.owner_id);
    const previousSnapshot = record(currentPayload.previous);
    const hasSnapshot = Object.keys(previousSnapshot).length > 0;
    const previousHistory = array(item.shoplingRegistrationHistory).map(record);
    const hasExistingGoods =
      currentPayload.hasExistingGoods === true || itemGoodsKeys(item).length > 0;
    let newSelfCodeBase = text(currentPayload.newSelfCodeBase) || nextSelfCode();

    const historyEntry = Object.keys(record(currentPayload.historyEntry)).length
      ? record(currentPayload.historyEntry)
      : {
          registrationType: hasExistingGoods
            ? "seo_inventory_append"
            : "seo_run_initial",
          seoRunId: run.run_id,
          status: "reserved",
          archivedAt: now,
          previousSelfCodeBase: text(item.selfCodeBase),
          previousProducts: item.shoplingProducts,
          previousSeoFinal: item.seoFinal ?? null,
          newSeoFinal: seoFinal,
        };

    let registrationPayload: UnknownRecord = {
      ...latestPayload,
      queuedAt: text(currentPayload.queuedAt) || now,
      reservedAt: text(currentPayload.reservedAt) || now,
      hasExistingGoods,
      newSelfCodeBase,
      historyEntry,
      retryCount,
      nextRetryAt: "",
      previous: hasSnapshot
        ? previousSnapshot
        : {
            shoplingProducts: item.shoplingProducts,
            seoFinal: item.seoFinal ?? null,
            selfCodeBase: text(item.selfCodeBase),
            mallSeoApply: item.mallSeoApply ?? null,
            pricePolicy: item.pricePolicy ?? null,
            shoplingRegistrationHistory: previousHistory,
          },
    };
    latestPayload = registrationPayload;

    item = {
      ...item,
      seoFinal,
      selfCodeBase: newSelfCodeBase,
      mallSeoApply: null,
      pricePolicy: null,
      shoplingRegistrationHistory:
        hasExistingGoods &&
        !previousHistory.some((entry) => text(entry.seoRunId) === run.run_id)
          ? [...previousHistory, historyEntry]
          : previousHistory,
      seoRunDispatch: {
        status: "prepared",
        seoRunId: run.run_id,
        preparedAt: now,
        newSelfCodeBase,
      },
    };

    const draftId = text(run.input_payload.receiptDraftId);
    const scopedRun = run.run_id.startsWith("seo-run-receipt-cycle-");
    const scope = scopedRun && draftId ? await (await import("./receiptSeoStore")).loadReceiptCardScope(run.owner_id,draftId,run.launch_item_id) : undefined;
    const {receiptScopedCard} = await import("./receiptSeoCardScope");
    const cardForUpload = receiptScopedCard(item,scope);
    let historicalOptionRecovery:
      | Awaited<ReturnType<typeof recoverProductLaunchOrderOptionsFromSuccessfulUpload>>
      | null = null;
    if (!array(cardForUpload.orderOptions).length) {
      historicalOptionRecovery =
        await recoverProductLaunchOrderOptionsFromSuccessfulUpload(
          config,
          run.launch_item_id,
          state.policy,
        );
      if (historicalOptionRecovery) {
        cardForUpload.orderOptions = historicalOptionRecovery.options;
      }
    }
    if (!array(cardForUpload.orderOptions).length) {
      throw new Error(
        "발주·입고 옵션가격이 없습니다. 동일 카드 과거 성공등록에서도 복구할 옵션을 찾지 못했습니다.",
      );
    }

    const stockIndex = buildProductLaunchStockStatusIndex(
      await loadProductLaunchShoplingStockSnapshot({ maxAgeMs: 0 }),
    );
    const stockAvailability = classifyProductLaunchStockAvailability(cardForUpload, stockIndex,!!scope);
    const stockBlockReason = productLaunchStockBlockReason(stockAvailability);
    if (stockBlockReason) throw new Error(stockBlockReason);

    const recentJobs = await readRecentUploadJobs(config, run.launch_item_id, run.owner_id);
    const sameCodeJob = recentJobs.find(
      (job) => selfCodeBaseFromPayload(job.payload) === normalizeCode(newSelfCodeBase),
    );
    if (currentPayload.pendingUploadId && (!sameCodeJob ||
        sameCodeJob.id !== currentPayload.pendingUploadId ||
        sameCodeJob.request_id !== currentPayload.pendingRequestId)) {
      throw new Error("기존 등록 요청의 저장 여부가 불명확합니다. 원래 접수를 먼저 확인하세요.");
    }
    if (sameCodeJob) {
      if (run.run_id.startsWith("seo-run-receipt-cycle-") && record(sameCodeJob.payload).receiptRunId !== run.run_id)
        throw Error("같은 자사상품코드가 다른 등록회차에 있습니다. 원래 업로드 연결을 확인하세요.");
      const sameStatus = text(sameCodeJob.status);
      if (["queued", "running", "success"].includes(sameStatus)) {
        latestPayload = {
          ...registrationPayload,
          attachedExistingJob: true,
          attachedAt: now,
        };
        await persistPreparedItem(
          config,
          { userId: run.owner_id, email: run.owner_email },
          state,
          items,
          itemIndex,
          item,
        );
        await patchRun(config, run.run_id, {
          registration_status: sameStatus === "running" ? "running" : "queued",
          registration_job_id: text(sameCodeJob.id),
          registration_request_id: text(sameCodeJob.request_id),
          registration_payload: latestPayload,
        });
        return { started: false, attached: true };
      }
      if (sameStatus !== "failed" || currentPayload.pendingUploadId) {
        throw new Error("이전 업로드가 일부 접수됐거나 결과가 불명확합니다. 상품코드별 접수를 확인하세요.");
      }
      newSelfCodeBase = nextSelfCode();
      item.selfCodeBase = newSelfCodeBase;
      item.seoRunDispatch = {
        ...record(item.seoRunDispatch),
        newSelfCodeBase,
        rotatedAt: now,
        rotationReason: "previous_same_self_code_job_failed",
      };
      registrationPayload = {
        ...registrationPayload,
        previousAttemptSelfCodeBase: registrationPayload.newSelfCodeBase,
        newSelfCodeBase,
      };
      latestPayload = registrationPayload;
    }

    if (needsShoplingSelfCodeRotation(item)) {
      const rotated = rotateShoplingSelfCodeForRetry({
        item,
        allItems: items,
        now,
      });
      item = rotated.item;
      newSelfCodeBase = rotated.selfCodeBase;
      registrationPayload = {
        ...registrationPayload,
        previousAttemptSelfCodeBase: registrationPayload.newSelfCodeBase,
        newSelfCodeBase,
        retrySelfCode: {
          previousSelfCodeBase: rotated.previousSelfCodeBase,
          selfCodeBase: rotated.selfCodeBase,
          reason: "SHOPLING_SELF_CODE_DUPLICATE",
          rotatedAt: now,
        },
      };
      latestPayload = registrationPayload;
    }

    const previousKeys = itemGoodsKeys({shoplingProducts: historyEntry.previousProducts ?? previousSnapshot.shoplingProducts ?? item.shoplingProducts});
    let receiptCosts: Map<string,import("./receiptSeoPortfolio").ReceiptSeoOptionCost> | undefined;
    if (scopedRun) {
      const { receiptCycleRunId } = await import("./receiptSeoCycle");
      if (!draftId || receiptCycleRunId(run.owner_id,draftId,run.launch_item_id) !== run.run_id) throw Error("입고 차시와 등록회차가 다릅니다.");
    }
    if (run.run_id.startsWith("seo-run-receipt-")) {
      const {loadReceiptSeoOptionCosts} = await import("./receiptSeoStore");
      const options = array(cardForUpload.orderOptions);
      const codes = options.map(value => normalizeCode(record(value).barcode || (options.length === 1 ? item.barcode : "")));
      const {receiptExplicitUnits} = await import("./receiptSeoPortfolio");
      receiptCosts = await loadReceiptSeoOptionCosts(codes, previousKeys, draftId || undefined, draftId ? receiptExplicitUnits(cardForUpload) : undefined);
      if(draftId){
        const {receiptCycleCostHash}=await import("./receiptSeoCycle");
        const selected=array(run.input_payload.receiptOptionBcodes).map(normalizeCode).sort();
        if(!selected.length || JSON.stringify(selected)!==JSON.stringify([...receiptCosts.keys()].sort()) ||
           run.input_payload.receiptCostHash!==receiptCycleCostHash(receiptCosts.values()))throw Error("이번 입고 옵션·원가 승인 범위와 등록 원장이 다릅니다.");
      }
    }
    const jobId = randomUUID();
    const requestId = `product-launch-${Date.now()}-${jobId.slice(0, 8)}`;
    const prepared = receiptScopedCard(item,scope);
    const fixedCosts = await loadFixedRegistrationCosts(prepared, previousKeys, receiptCosts);
    const basePayload = buildProductLaunchShoplingPayload(
      applyProductLaunchStockAvailability(prepared, stockAvailability), state.policy, requestId, receiptCosts, fixedCosts,
      // Earlier uploads are matched above. This request creates a separate listing.
      "new-seo-listing",
    );
    requireDispatchParts(basePayload);
    if(draftId && basePayload.channels.some(channel=>[...receiptCosts!.keys()].some(b=>
        channel.options.filter(o=>o.barcode===b && o.stockStatus==="ON_SALE").length!==1)))throw Error("입고 옵션의 판매 가능 상태와 신규등록 자료를 확인하세요.");
    await persistPreparedItem(
      config,
      { userId: run.owner_id, email: run.owner_email },
      state,
      items,
      itemIndex,
      item,
    );

    const payload = { ...basePayload,
      ...(draftId && {receiptDraftId:draftId, receiptRunId:run.run_id,
        receiptFixedCosts:[...fixedCosts].filter(([barcode])=>receiptCosts?.has(barcode)).map(([barcode,basis])=>({barcode,...basis}))}),
      ...(receiptCosts && {receiptOptionCosts: [...receiptCosts.values()]}),
      ...(historicalOptionRecovery && {optionRecovery: historicalOptionRecovery.evidence}),
    };
    const jobRow = {
      id: jobId,
      owner_id: run.owner_id,
      owner_email: run.owner_email,
      launch_item_id: run.launch_item_id,
      request_id: requestId,
      status: "queued",
      payload,
      created_at: now,
      updated_at: now,
    };
    // Persist the intended identity first. A lost INSERT reply must never
    // allocate a new product code on the next worker pulse.
    latestPayload = { ...registrationPayload, newSelfCodeBase, pendingUploadId: jobId, pendingRequestId: requestId };
    await patchRun(config, run.run_id, {
      registration_status: "submitting",
      registration_payload: latestPayload,
    });
    const inserted = await insertUploadJob(config, jobRow);
    if (inserted.id !== jobId || inserted.request_id !== requestId ||
        inserted.launch_item_id !== run.launch_item_id || inserted.owner_id !== run.owner_id) {
      throw new Error("샵플링 업로드 접수 번호가 일치하지 않아 전송을 보류했습니다.");
    }
    latestPayload = {
      ...registrationPayload,
      newSelfCodeBase,
      dispatchJobId: jobId,
      dispatchRequestId: requestId,
      dispatchPreparedAt: new Date().toISOString(),
      error: "",
    };
    await patchRun(config, run.run_id, {
      registration_status: "queued",
      registration_job_id: jobId,
      registration_request_id: requestId,
      registration_payload: latestPayload,
    });

    try {
      await dispatchLaunchWorkflow(jobId, requestId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Shopling workflow dispatch failed";
      if (error instanceof DispatchRejected) {
        await markUploadJobFailed(config, jobId, message);
        throw error;
      }
      await patchRun(config, run.run_id, {
        registration_payload: {
          ...latestPayload,
          dispatchUnconfirmedAt: new Date().toISOString(),
          error: "실행 응답 미확인 · 같은 접수 번호로 결과를 확인 중입니다.",
        },
      });
      return { started: false, deferred: true };
    }

    latestPayload = {
      ...latestPayload,
      dispatchedAt: new Date().toISOString(),
      error: "",
    };
    await patchRun(config, run.run_id, {
      registration_status: "queued",
      registration_job_id: jobId,
      registration_request_id: requestId,
      registration_payload: latestPayload,
    });
    return { started: true, jobId, requestId };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Shopling 등록 준비 실패";
    const transient = isTransientRegistrationError(message);
    const nextRetryCount = retryCount + 1;
    const retryable = transient && !latestPayload.pendingUploadId && !latestPayload.dispatchJobId &&
      nextRetryCount <= MAX_TRANSIENT_RETRIES;
    await patchRun(config, run.run_id, {
      registration_status: retryable ? "queued" : "failed",
      registration_job_id: text(latestPayload.dispatchJobId),
      registration_request_id: text(latestPayload.dispatchRequestId),
      registration_payload: {
        ...latestPayload,
        serverQueue: true,
        error: message,
        retryCount: nextRetryCount,
        lastFailedAt: new Date().toISOString(),
        nextRetryAt: retryable
          ? new Date(Date.now() + Math.min(120_000, 20_000 * nextRetryCount)).toISOString()
          : "",
      },
    });
    return { started: false, failed: true, retryable, error: message };
  }
}

async function monitorActiveRegistrations(
  config: ProductLaunchAdminConfig,
  runs: RegistrationRun[],
  maxMonitors: number,
) {
  const active = runs
    .filter((run) => run.registration_job_id)
    .slice(0, maxMonitors);
  const jobs = await readUploadJobsByIds(
    config,
    active.map((run) => run.registration_job_id),
  );
  const byId = new Map(jobs.map((job) => [text(job.id), job]));
  let runningCount = 0;
  let terminalFailureCount = 0;
  for (const run of active) {
    const job = byId.get(run.registration_job_id);
    if (!job) continue;
    const status = text(job.status);
    if (["queued", "running"].includes(status)) {
      await patchRun(config, run.run_id, {
        registration_status: status,
        registration_payload: {
          ...run.registration_payload,
          error: "",
          lastJobObservedAt: new Date().toISOString(),
        },
      });
      if (status === "running") runningCount += 1;
      continue;
    }
    if (["failed", "partial_failure"].includes(status)) {
      const error =
        text(job.error_message) ||
        text(record(job.result).error_message) ||
        `Shopling 등록 ${status}`;
      await patchRun(config, run.run_id, {
        registration_status: "failed",
        registration_payload: {
          ...run.registration_payload,
          error,
          uploadJobTerminalStatus: status,
          uploadJobFailedAt: text(job.completed_at) || new Date().toISOString(),
        },
      });
      terminalFailureCount += 1;
    }
  }
  return { monitoredCount: active.length, runningCount, terminalFailureCount };
}

function eligibleStartRuns(runs: RegistrationRun[], maxStarts: number) {
  const itemKey = (run: RegistrationRun) => JSON.stringify([run.owner_id, run.launch_item_id]);
  const active = new Set(runs.filter(run => run.registration_job_id || run.registration_status === "running").map(itemKey));
  const candidates = runs.filter(run => !active.has(itemKey(run)) &&
    ["queued", "submitting"].includes(run.registration_status));
  const earliestByItem = new Map<string, RegistrationRun>();
  for (const run of candidates) {
    const existing = earliestByItem.get(itemKey(run));
    if (!existing || (run.registration_status === "submitting" && existing.registration_status !== "submitting") ||
        (run.registration_status === existing.registration_status && run.run_created_at < existing.run_created_at)) {
      earliestByItem.set(itemKey(run), run);
    }
  }
  const now = Date.now();
  return [...earliestByItem.values()]
    .filter(run => !(Date.parse(text(run.registration_payload.nextRetryAt)) > now) &&
      (run.registration_status !== "submitting" || Date.parse(run.updated_at) <= now - 300_000))
    .sort((a, b) => a.run_created_at.localeCompare(b.run_created_at))
    .slice(0, maxStarts);
}

export async function processSeoRunShoplingRegistrationQueue(options: {
  maxStarts?: number;
  maxMonitors?: number;
} = {}) {
  const configResult = getProductLaunchAdminConfig();
  if (!configResult.ok) {
    throw new Error("Shopling 서버 등록큐 저장소가 설정되지 않았습니다.");
  }
  const config = configResult.value;
  const maxStarts = Math.max(
    1,
    Math.min(12, Math.floor(options.maxStarts ?? DEFAULT_MAX_STARTS)),
  );
  const maxMonitors = Math.max(
    1,
    Math.min(200, Math.floor(options.maxMonitors ?? DEFAULT_MAX_MONITORS)),
  );
  const runs = await readRegistrationRuns(config);
  const monitor = await monitorActiveRegistrations(config, runs, maxMonitors);
  const starts = eligibleStartRuns(runs, maxStarts);
  let startedCount = 0;
  let attachedCount = 0;
  let failedCount = 0;
  let deferredCount = 0;
  const startedRuns: string[] = [];

  // Prepare sequentially because all launch items for one owner share one legacy state row.
  // Shopling workflows themselves run concurrently after dispatch, so this avoids lost-update races
  // without sacrificing throughput at the external worker layer.
  for (const run of starts) {
    const result = await startRegistrationRun(config, run);
    if (result.started) {
      startedCount += 1;
      startedRuns.push(run.run_id);
    } else if ("attached" in result && result.attached) {
      attachedCount += 1;
    } else if ("deferred" in result && result.deferred) {
      deferredCount += 1;
    } else if ("failed" in result && result.failed) {
      failedCount += 1;
    }
  }

  return {
    queuedOrActiveCount: runs.length,
    startedCount,
    attachedCount,
    failedCount,
    deferredCount,
    startedRuns,
    ...monitor,
  };
}
