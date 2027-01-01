import { receiptScopedCard } from "@/lib/receiptSeoCardScope";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { loadReceiptCardScope, readReceiptSeoReport } from "@/lib/receiptSeoStore";
import { seoBulkShoplingGoodsKeys } from "@/lib/seoBulkShoplingSource";
import { productLaunchSeoMaterialReadiness } from "@/lib/productLaunchSeoMaterialReadiness";
import { legacySeoRegistrationExclusion } from "@/lib/legacySeoRegistrationPolicy";
import { after, NextRequest } from "next/server";
import { validate1688Url } from "@/lib/keywordEngineElonLabV2";
import { wakeOpsDispatchTask } from "@/lib/opsAdaptiveDispatcher";
import { readProductLaunchNormalizedItems } from "@/lib/productLaunchTrackerNormalizedStore";
import { requireSeoTitleLedgerContext } from "@/lib/seoTitleLedgerServer";
import {
  archiveSeoRunJobs,
  insertSeoRunJobs,
  listSeoRunJobs,
  patchOwnedSeoRunJobs,
  retrySeoRunJobs,
  type SeoRunJobInsert,
} from "@/lib/seoRunJobServer";
import { runCoalescedSeoRunShoplingWorkerPulse } from "@/lib/seoRunShoplingWorkerPulse";
import { runCoalescedSeoRunWorkerPulse } from "@/lib/seoRunWorkerPulse";
import {
  buildProductLaunchStockStatusIndex,
  classifyProductLaunchStockAvailability,
  loadProductLaunchShoplingStockSnapshot,
  productLaunchStockBlockReason,
} from "@/lib/productLaunchStockAvailability";
import {
  mergeSeoProhibitedKeywordLists,
  readCombinedSeoProhibitedKeywordTerms,
} from "@/lib/seoProhibitedKeywordPolicy";
import { normalizeSeoRequiredKeywords } from "@/lib/seoRequiredKeywords";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_ENQUEUE_RUNS = 250;
const CUSTOM_BLOCKED_LIMIT = 200;
const SEO_RUN_BUSY_MAX_JOBS = 4;

type UnknownRecord = Record<string, unknown>;

type RequestedRun = {
  runId: string;
  itemId: string;
  batchId: string;
  runCreatedAt: string;
  autoQueueShoplingRegistration: boolean;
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

function stringList(value: unknown, limit = 500) {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    const normalized = text(entry);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
    if (result.length >= limit) break;
  }
  return result;
}

function normalizeRunId(value: unknown) {
  const normalized = text(value);
  return /^seo-run-[A-Za-z0-9-]{8,160}$/.test(normalized) ? normalized : "";
}

function normalizeBatchId(value: unknown) {
  const normalized = text(value);
  return /^seo-bulk-[A-Za-z0-9-]{8,160}$/.test(normalized)
    ? normalized
    : `seo-bulk-${crypto.randomUUID()}`;
}

function normalizeRequestedRuns(value: unknown, fallbackBatchId: string) {
  const result: RequestedRun[] = [];
  const seen = new Set<string>();
  for (const entry of array(value)) {
    const row = record(entry);
    const runId = normalizeRunId(row.runId);
    const itemId = text(row.id || row.itemId);
    if (!runId || !itemId || itemId.length > 180 || seen.has(runId)) continue;
    seen.add(runId);
    const parsed = Date.parse(text(row.runCreatedAt));
    result.push({
      runId,
      itemId,
      batchId: normalizeBatchId(row.batchId || fallbackBatchId),
      runCreatedAt: Number.isFinite(parsed)
        ? new Date(parsed).toISOString()
        : new Date().toISOString(),
      autoQueueShoplingRegistration:
        row.autoQueueShoplingRegistration === true,
    });
    if (result.length >= MAX_ENQUEUE_RUNS) break;
  }
  return result;
}

function titleRows(value: unknown) {
  return array(record(value).mallTitles)
    .map(record)
    .map((row) => text(row.title))
    .filter(Boolean);
}

function historicalMallTitles(item: UnknownRecord) {
  const titles = [...titleRows(item.seoFinal)];
  for (const value of array(item.shoplingRegistrationHistory)) {
    const entry = record(value);
    for (const key of [
      "previousSeoFinal",
      "seoFinal",
      "registeredSeoFinal",
      "newSeoFinal",
    ]) {
      titles.push(...titleRows(entry[key]));
    }
  }
  return titles;
}

function resultMallTitles(value: unknown) {
  const payload = record(value);
  return titleRows(payload.seoFinal || record(payload.result).seoFinal);
}

function optionText(item: UnknownRecord) {
  return array(item.orderOptions)
    .map(record)
    .map((row) =>
      [row.saleOption, row.chinaOption, row.optionName, row.barcode]
        .map(text)
        .filter(Boolean)
        .join(" / "),
    )
    .filter(Boolean)
    .join("\n");
}

function sourceUrl(item: UnknownRecord) {
  const detailPageSource = record(item.detailPageSource);
  const candidates = [
    record(item.seoFinal).sourceUrl,
    item.primaryChinaProductLink,
    detailPageSource.primaryUrl,
    ...array(item.chinaProductLinks),
    ...array(detailPageSource.urls),
  ];
  for (const value of candidates) {
    const candidate = record(value);
    const url = text(candidate.url || candidate.href || candidate.value || value);
    if (validate1688Url(url)) return url;
  }
  return "";
}

function runIds(value: unknown) {
  return stringList(value, 500).filter((value) => value.length <= 180);
}

function scheduleSeoRunWorker(
  workerId: string,
  maxJobs: number,
  logPrefix: string,
) {
  after(async () => {
    await runCoalescedSeoRunWorkerPulse({
      workerId,
      maxJobs: Math.max(1, Math.min(SEO_RUN_BUSY_MAX_JOBS, maxJobs)),
      timeBudgetMs: 240_000,
      leaseSeconds: 300,
    }).catch((error) => {
      console.error(`${logPrefix} background worker failed`, error);
    });
  });
}

function scheduleShoplingRegistrationWorker(
  workerId: string,
  logPrefix: string,
) {
  after(async () => {
    await wakeOpsDispatchTask("seo-run-worker", 0).catch(() => false);
    await runCoalescedSeoRunShoplingWorkerPulse({
      workerId,
      leaseSeconds: 150,
    }).catch((error) => {
      console.error(`${logPrefix} background worker failed`, error);
    });
  });
}

export async function GET(request: NextRequest) {
  const authenticated = await requireSeoTitleLedgerContext(request);
  if (!authenticated.ok) return authenticated.response;
  const includeArchived = request.nextUrl.searchParams.get("includeArchived") === "true";
  const ids = request.nextUrl.searchParams.getAll("runId");
  if (ids.length > 20 || ids.some(id => !normalizeRunId(id))) {
    return Response.json({ ok: false, message: "조회할 등록회차를 확인하세요." }, { status: 400 });
  }
  const jobs = await listSeoRunJobs(authenticated.value, {
    includeArchived,
    runIds: ids,
    limit: ids.length || (includeArchived ? 1000 : 600),
  });
  return Response.json({ ok: true, jobs });
}

export async function POST(request: NextRequest) {
  const authenticated = await requireSeoTitleLedgerContext(request);
  if (!authenticated.ok) return authenticated.response;
  const body = record(await request.json().catch(() => ({})));
  const action = text(body.action) || "enqueue";
  const context = authenticated.value;

  if (action === "enqueue") {
    const fallbackBatchId = normalizeBatchId(body.batchId);
    const requested = normalizeRequestedRuns(body.runs, fallbackBatchId);
    if (requested.length !== array(body.runs).length) {
      return Response.json({ ok: false, message: "등록회차 누락·중복 또는 묶음 크기 초과입니다. 선택 목록을 확인하세요." }, { status: 422 });
    }
    const preparation = body.receiptPreparation === undefined ? null : record(body.receiptPreparation);
    if (preparation && !isSameOriginOpsRequest(request)) return new Response(null,{status:403});
    if (preparation && (!body.receiptDraftId || requested.length !== Object.keys(preparation).length ||
      requested.some(r=>r.autoQueueShoplingRegistration || !r.runId.startsWith("seo-run-receipt-cycle-")))) {
      return Response.json({ok:false,message:"이번 차시의 SEO 자료 준비 대상을 다시 확인하세요."},{status:409});
    }
    if (!requested.length) {
      return Response.json(
        {
          ok: false,
          code: "SEO_RUNS_REQUIRED",
          message: "서버에서 실행할 SEO 등록회차가 없습니다.",
        },
        { status: 400 },
      );
    }
    const receiptBasis = new Map<string,{receiptOptionBcodes:string[];receiptCostHash:string}>();
    const receiptRuns = requested.filter(run => run.runId.startsWith("seo-run-receipt-"));
    if (receiptRuns.length || body.receiptDraftId !== undefined || requested.some(r => r.autoQueueShoplingRegistration)) {
      if (body.receiptDraftId !== undefined && (typeof body.receiptDraftId !== "string" || receiptRuns.length !== requested.length)) {
        return Response.json({ok:false, message:"입고 차시의 등록 대상을 확인하세요."}, {status:409});
      }
      const report = await readReceiptSeoReport(context, typeof body.receiptDraftId === "string" ? body.receiptDraftId : undefined);
      const covered = new Set(report.coveredItemIds);
      if (requested.some(r => covered.has(r.itemId) && r.autoQueueShoplingRegistration && !receiptRuns.includes(r))) {
        return Response.json({ok:false,message:"입고 상품의 기존 회차를 6단계 또는 오늘 자동운영에서 이어가세요."},{status:409});
      }
      for (const run of receiptRuns) {
        const rows = report.rows.filter(row => row.itemId === run.itemId && row.runId === run.runId);
        const permitted = preparation
          ? rows.every(row => row.costHash && row.costHash === preparation[run.runId] &&
            (row.preparation === "can_prepare" || row.state === "NEW"))
          : rows.every(row => ["NEW","ACTIVE","READY"].includes(row.state));
        if (!rows.length || !permitted) {
          return Response.json({ok:false, message:"입고·가격·판매중·마켓 근거가 변경됐습니다. 현재 대상을 확인하세요."}, {status:409});
        }
        // Recheck the market proof and capacity after generation, at the actual handoff.
        if(body.receiptDraftId && run.runId.startsWith("seo-run-receipt-cycle-")){
          if(!rows[0].costHash || rows.some(r=>r.costHash!==rows[0].costHash))return Response.json({ok:false,message:"입고 가격 승인 범위 변경"},{status:409});
          receiptBasis.set(run.runId,{receiptOptionBcodes:rows.map(r=>r.barcode).sort(),receiptCostHash:rows[0].costHash});
        }
        run.autoQueueShoplingRegistration = false;
      }
    }
    const itemIds = [...new Set(requested.map((row) => row.itemId))];
    const items = await readProductLaunchNormalizedItems(
      context.config,
      context.identity.userId,
      itemIds,
    );
    const itemById = new Map<string, UnknownRecord>();
    for (const value of items) {
      const item = record(value);
      const itemId = text(item.id);
      if (itemId) itemById.set(itemId, item);
    }
    let stockIndex;
    try {
      stockIndex = buildProductLaunchStockStatusIndex(
        await loadProductLaunchShoplingStockSnapshot({ maxAgeMs: 0 }),
      );
    } catch (error) {
      console.error("[seo-run-enqueue] Shopling stock state unavailable", error);
      return Response.json(
        {
          ok: false,
          code: "SEO_RUN_INVENTORY_UNAVAILABLE",
          message:
            "재고 확인 서버에 연결하지 못해 대량등록을 안전하게 중단했습니다. 잠시 후 다시 시도해 주세요.",
        },
        { status: 503 },
      );
    }
    const existing = await listSeoRunJobs(context, {
      includeArchived: true,
      launchItemIds: itemIds,
      limit: 1000,
    });
    const serverTitlesByItem = new Map<string, string[]>();
    for (const job of existing) {
      const titles = serverTitlesByItem.get(job.launch_item_id) ?? [];
      titles.push(...resultMallTitles(job.result_payload));
      serverTitlesByItem.set(job.launch_item_id, titles);
    }
    const customBlockedTerms = mergeSeoProhibitedKeywordLists(
      await readCombinedSeoProhibitedKeywordTerms(
        context.identity.userId,
      ),
      stringList(body.customBlockedTerms, CUSTOM_BLOCKED_LIMIT),
    );
    const rows: SeoRunJobInsert[] = [];
    const missing: string[] = [];
    const excluded: string[] = [];
    for (const run of requested) {
      const originalItem = itemById.get(run.itemId);
      if (!originalItem) {
        missing.push(run.itemId);
        continue;
      }
      const scope = typeof body.receiptDraftId==="string" && receiptBasis.has(run.runId)
        ? await loadReceiptCardScope(context.identity.userId,body.receiptDraftId,run.itemId) : undefined;
      const item = receiptScopedCard(originalItem,scope);
      const registrationExclusion = legacySeoRegistrationExclusion(item,!!scope);
      if (registrationExclusion.excluded) {
        const model = text(item.modelNumber) || run.itemId;
        excluded.push(`${model}:${registrationExclusion.reason || "SEO 등록 제외"}`);
        continue;
      }
      const stock = classifyProductLaunchStockAvailability(item, stockIndex,!!scope);
      const stockBlockReason = productLaunchStockBlockReason(stock);
      if (stockBlockReason) {
        const model = text(item.modelNumber) || run.itemId;
        excluded.push(`${model}:${stockBlockReason}`);
        continue;
      }
      const materialReadiness = productLaunchSeoMaterialReadiness(item);
      if (!materialReadiness.ready) {
        const model = text(item.modelNumber) || run.itemId;
        const reason = materialReadiness.receiptPending
          ? "입고대기중"
          : materialReadiness.errors[0] || "등록 재료 부족";
        excluded.push(`${model}:${reason}`);
        continue;
      }
      let requiredKeywords;
      try {
        requiredKeywords = normalizeSeoRequiredKeywords({
          titleKeywords: item.requiredTitleKeywords,
          searchKeywords: item.requiredSearchKeywords,
        });
      } catch (error) {
        const model = text(item.modelNumber) || run.itemId;
        excluded.push(
          `${model}:${error instanceof Error ? error.message : "필수 키워드 입력 오류"}`,
        );
        continue;
      }
      const url = scope?.supplierUrl ?? sourceUrl(item);
      const category = text(item.shoplingCategory);
      const exclusions = [
        ...historicalMallTitles(item),
        ...(serverTitlesByItem.get(run.itemId) ?? []),
      ];
      rows.push({
        run_id: run.runId,
        batch_id: run.batchId,
        launch_item_id: run.itemId,
        tracker_row_number: Number(item.trackerRowNumber) || null,
        model_number: text(item.modelNumber),
        product_name: text(item.productName),
        source_url: url,
        run_created_at: run.runCreatedAt,
        input_payload: {
          ...(typeof body.receiptDraftId === "string" && { receiptDraftId: body.receiptDraftId, ...receiptBasis.get(run.runId) }),
          launchItemId: run.itemId,
          modelNumber: text(item.modelNumber),
          productName: text(item.productName),
          sourceUrl: url,
          shoplingGoodsKeys: scope?.sourceGoodsKeys ?? seoBulkShoplingGoodsKeys(item),
          optionText: optionText(item),
          supportingText: [category, text(item.productName), text(item.modelNumber)]
            .filter(Boolean)
            .join(" · "),
          mallTitleCategory: category,
          customBlockedTerms,
          requiredTitleKeywords: requiredKeywords.titleKeywords,
          requiredSearchKeywords: requiredKeywords.searchKeywords,
          variationSeed: run.runId,
          excludedMallTitles: [...new Set(exclusions)].slice(0, 1200),
          autoQueueShoplingRegistration:
            run.autoQueueShoplingRegistration,
        },
      });
    }
    if (!rows.length) {
      return Response.json(
        {
          ok: false,
          code: "SEO_RUN_ITEMS_NOT_READY",
          message: `등록회차를 만들 수 없습니다: ${[...missing, ...excluded].slice(0, 10).join(", ")}`,
        },
        { status: 422 },
      );
    }
    const inserted = await insertSeoRunJobs(context, rows);
    const jobs = await listSeoRunJobs(context, {
      runIds: rows.map((row) => row.run_id),
      includeArchived: true,
      limit: rows.length,
    });
    const expected = new Map(rows.map(row => [row.run_id, row]));
    if (jobs.length !== expected.size || jobs.some(job => {
      const row = expected.get(job.run_id);
      return !row || job.archived_at || job.launch_item_id !== row.launch_item_id ||
        job.batch_id !== row.batch_id || !expected.delete(job.run_id);
    })) {
      return Response.json({
        ok: false, code: "SEO_RUN_RECEIPT_MISMATCH",
        message: "등록회차의 상품 또는 접수 내역을 확인할 수 없습니다. 새 등록을 누르지 말고 기존 회차를 확인하세요.",
      }, { status: 409 });
    }
    scheduleSeoRunWorker(
      `enqueue:${context.identity.userId.slice(0, 8)}:${crypto.randomUUID()}`,
      rows.length,
      "[seo-run-enqueue]",
    );
    return Response.json({
      ok: true,
      requestedCount: requested.length,
      insertedCount: inserted.length,
      existingCount: Math.max(0, jobs.length - inserted.length),
      missing,
      excluded,
      jobs,
    });
  }

  const batchRetry = action === "retry_receipt_checkpoints";
  if (action === "retry" || batchRetry) {
    const ids = runIds(body.runIds);
    if (batchRetry || body.receiptDraftId !== undefined) {
      if (!isSameOriginOpsRequest(request)) return new Response(null,{status:403});
      const draftId = typeof body.receiptDraftId === "string" ? body.receiptDraftId.trim() : "";
      const revisions = batchRetry ? record(body.revisions) : { [ids[0]]: body.revision };
      if (!draftId || !ids.length || ids.length !== array(body.runIds).length ||
          ids.length > (batchRetry ? 20 : 1) || Object.keys(revisions).length !== ids.length ||
          ids.some(id => typeof revisions[id] !== "string" || !revisions[id])) {
        return Response.json({ok:false,message:"재실행할 차시와 상품을 확인하세요."},{status:400});
      }
      const report = await readReceiptSeoReport(context, draftId);
      const eligible = new Map(report.rows.filter(row => row.draftId === draftId && row.costHash && row.checkpointRetry)
        .map(row => [row.runId, row]));
      const jobs = [];
      const uncertain: string[] = [];
      for (const id of ids) {
        const row = eligible.get(id);
        if (!row?.checkpointRetry || row.checkpointRetry.revision !== revisions[id]) continue;
        try {
          const updated = await retrySeoRunJobs(context, [id], {
            draftId, revision: row.checkpointRetry.revision, costHash: row.costHash!,
          });
          jobs.push(...updated);
        } catch (error) {
          if (!batchRetry) throw error;
          uncertain.push(id);
        }
      }
      if (!jobs.length && !batchRetry) return Response.json({ok:false,message:"기존 작업 상태가 바뀌었습니다. 새로고침한 결과를 확인하세요."},{status:409});
      if (jobs.length) scheduleSeoRunWorker(`retry:${context.identity.userId.slice(0, 8)}:${crypto.randomUUID()}`, jobs.length, "[seo-run-retry]");
      return Response.json({ok:true, jobs:batchRetry ? jobs.map(job => ({run_id:job.run_id})) : jobs, uncertain});
    }
    const jobs = await retrySeoRunJobs(context, ids);
    scheduleSeoRunWorker(
      `retry:${context.identity.userId.slice(0, 8)}:${crypto.randomUUID()}`,
      Math.max(1, ids.length),
      "[seo-run-retry]",
    );
    return Response.json({ ok: true, jobs });
  }

  if (action === "archive") {
    const jobs = await archiveSeoRunJobs(context, runIds(body.runIds));
    return Response.json({ ok: true, jobs });
  }

  if (action === "queue_registration") {
    const ids = runIds(body.runIds);
    const retryFailed = body.retryFailed === true;
    if (!ids.length) {
      return Response.json(
        { ok: false, message: "Shopling 서버 등록큐에 넣을 RUN이 없습니다." },
        { status: 400 },
      );
    }
    const current = await listSeoRunJobs(context, {
      runIds: ids,
      includeArchived: false,
      limit: ids.length,
    });
    const queuedOrActive = current.filter(
      (job) =>
        job.status === "ready" &&
        ["submitting", "queued", "running"].includes(
          job.registration_status,
        ),
    );
    const failedRows = current.filter(
      (job) => job.status === "ready" && job.registration_status === "failed",
    );
    const eligible = current
      .filter((job) => job.status === "ready")
      .filter((job) => {
        if (["submitting", "queued", "running", "success"].includes(job.registration_status)) {
          return false;
        }
        if (job.registration_status === "failed") return retryFailed;
        return job.registration_status === "idle";
      })
      .map((job) => job.run_id);
    if (!eligible.length) {
      if (queuedOrActive.length) {
        scheduleShoplingRegistrationWorker(
          `queue-wakeup:${context.identity.userId.slice(0, 8)}:${crypto.randomUUID()}`,
          "[seo-run-shopling-wakeup]",
        );
      }
      return Response.json({
        ok: true,
        requestedCount: ids.length,
        queuedCount: 0,
        skippedCount: ids.length,
        jobs: current,
        message:
          !retryFailed && failedRows.length
            ? `${failedRows.length}개 등록 실패 건은 일반 일괄등록에서 제외했습니다. 실패 패널에서 원인을 수정한 뒤 명시적으로 다시시도하세요.`
            : queuedOrActive.length
              ? `${queuedOrActive.length}개 RUN이 이미 서버 등록큐에 있습니다. worker를 다시 깨웠습니다.`
              : "이미 처리 중이거나 등록 완료된 RUN입니다.",
      });
    }
    const jobs = await patchOwnedSeoRunJobs(context, eligible, {
      registration_status: "queued",
      registration_job_id: "",
      registration_request_id: "",
    });
    scheduleShoplingRegistrationWorker(
      `queue:${context.identity.userId.slice(0, 8)}:${crypto.randomUUID()}`,
      "[seo-run-shopling-queue]",
    );
    return Response.json({
      ok: true,
      requestedCount: ids.length,
      queuedCount: jobs.length,
      skippedCount: Math.max(0, ids.length - jobs.length),
      jobs,
      message: `${jobs.length}개 RUN을 서버 Shopling 등록큐에 넣고 worker를 시작했습니다. 브라우저를 닫아도 계속 처리됩니다.${!retryFailed && failedRows.length ? ` 등록 실패 ${failedRows.length}개는 자동 재시도에서 제외했습니다.` : ""}`,
    });
  }

  if (action === "update_registration") {
    const ids = runIds(body.runIds);
    const registrationStatus = text(body.registrationStatus);
    if (
      ![
        "idle",
        "submitting",
        "queued",
        "running",
        "success",
        "failed",
      ].includes(registrationStatus)
    ) {
      return Response.json(
        { ok: false, message: "지원하지 않는 Shopling 등록 상태입니다." },
        { status: 400 },
      );
    }
    const jobs = await patchOwnedSeoRunJobs(context, ids, {
      registration_status: registrationStatus,
      registration_job_id: text(body.registrationJobId).slice(0, 180),
      registration_request_id: text(body.registrationRequestId).slice(0, 180),
      registration_payload: record(body.registrationPayload),
    });
    return Response.json({ ok: true, jobs });
  }

  return Response.json(
    { ok: false, message: `지원하지 않는 SEO RUN 작업입니다: ${action}` },
    { status: 400 },
  );
}
