import {
  SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE,
  normalizeShoplingStockSyncInput,
  storeInventoryOperation,
  type ExactInventoryAfterReset,
  type InventoryStockControlReport,
} from "@/lib/inventoryStockControl";
import {
  loadLatestInventoryStockSalesTailSnapshots,
} from "@/lib/inventoryStockSalesTail";
import { loadAuthoritativeInventoryStockReport } from "@/lib/inventoryStockAuthoritativeReport";
import { loadShoplingStockRetransmissionState } from "@/lib/inventoryShoplingRetransmission";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { withInventoryReadGuard } from "@/lib/inventoryStockReadGuard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

const SHOPLING_STOCK_CANARY_PREPARATION_OPERATION_TYPE =
  "SHOPLING_STOCK_CANARY_PREPARATION";
const CANONICAL_COVERAGE_BLOCK_REASON =
  "품절 초기화 이후의 Canonical 판매 범위를 완전히 확인하지 못했습니다.";
const INVENTORY_QUEUE_MODE_HEADER = "x-commerce-os-inventory-queue-mode";
const KNOWN_TERMINAL_RECOVERY_ACTION = "RECOVER_KNOWN_SHOPLING_TERMINAL";
const LEGACY_KNOWN_TERMINAL_RECOVERY_ACTION = "RECOVER_BBB4_3_HF41_TERMINAL";
const KNOWN_TERMINAL_RECOVERY_INCIDENTS = {
  "BBB4-3": {
    productKind: "SINGLE",
    incidentId: "shopling-bbb4-3-hf41-terminal-20261030",
    terminalFooter: "상품상태 변경 전송이 완료되었습니다.",
    retransmissionRequestId:
      "owner-request-20261101140024695-b4d64f55-042d-4a04-9f7b-6dabf75f3969",
    allowPendingReplayRecovery: true,
  },
  "BBD3-1": {
    productKind: "OPTION",
    incidentId: "shopling-bbd3-1-hf45-terminal-20261030",
    terminalFooter: "상품옵션 수정 전송이 완료되었습니다.",
    retransmissionRequestId:
      "owner-request-20261101140024695-b4d64f55-042d-4a04-9f7b-6dabf75f3969",
    allowPendingReplayRecovery: true,
  },
  "BBD8-1": {
    productKind: null,
    incidentId: "shopling-bbd8-1-hf51-terminal-20261102",
    terminalFooter: "상품상태 변경 전송이 완료되었습니다.",
    latestSyncAt: "2026-11-01T14:36:34.755Z",
    retransmissionRequestId:
      "owner-request-20261101140024695-b4d64f55-042d-4a04-9f7b-6dabf75f3969",
    resultCounts: { total: 108, success: 83, failure: 25 },
  },
  "BBA7-1": {
    productKind: "SINGLE",
    incidentId: "shopling-bba7-1-hf53-terminal-20261102",
    terminalFooter: "상품상태 변경 전송이 완료되었습니다.",
    latestSyncAt: "2026-11-02T03:29:04.745Z",
    retransmissionRequestId:
      "owner-retry-20261102032732917-926c5f41-9761-482a-a74b-3e51ae8da686",
  },
} as const satisfies Record<
  string,
  {
    productKind: "SINGLE" | "OPTION" | null;
    incidentId: string;
    terminalFooter: string;
    latestSyncAt?: string;
    retransmissionRequestId?: string;
    resultCounts?: { total: number; success: number; failure: number };
    allowPendingReplayRecovery?: boolean;
  }
>;

type QueueMode = "observe" | "execute";

function unauthorized() {
  return Response.json(
    {
      ok: false,
      code: "SHOPLING_STOCK_SYNC_UNAUTHORIZED",
      message: "Shopling 재고상태 동기화 기록 권한이 필요합니다.",
    },
    { status: 401, headers: { "cache-control": "no-store" } },
  );
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

function normalizedBarcode(value: unknown) {
  return text(value)
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\s+/g, "");
}

function numericGoodsKey(value: unknown) {
  const normalized = text(value);
  return /^\d+$/.test(normalized) ? normalized : "";
}

function truthy(value: unknown) {
  return value === true || text(value).toLowerCase() === "true";
}

function queueMode(request: Request): QueueMode {
  const requested = text(
    request.headers.get(INVENTORY_QUEUE_MODE_HEADER) ||
      new URL(request.url).searchParams.get("mode"),
  ).toLowerCase();
  return requested === "observe" ? "observe" : "execute";
}

function confirmedPreparationEvidence(
  input: Record<string, unknown>,
  output: Record<string, unknown>,
) {
  return Boolean(
    truthy(input.preparationOnly) &&
      text(output.state).toUpperCase() === "A6_UNIQUENESS_CONFIRMED" &&
      Number(output.a6SearchResultCount) === 1 &&
      text(output.externalBarcodeCollisionCheck).toUpperCase() ===
        "EXACT_ONE_ROW_CONFIRMED",
  );
}

async function loadPreparedGoodsKeysByBarcode() {
  const result = new Map<string, Set<string>>();
  const admin = await createSupabaseAdminClient();
  if (!admin) return result;
  const response = await admin
    .from("commerce_operation_runs")
    .select("status,input_snapshot,result_snapshot,started_at")
    .eq("operation_type", SHOPLING_STOCK_CANARY_PREPARATION_OPERATION_TYPE)
    .order("started_at", { ascending: true })
    .limit(2_000);
  if (response.error) return result;

  const preparedRows = Array.isArray(response.data)
    ? (response.data as Array<Record<string, unknown>>)
    : [];
  for (const row of preparedRows) {
    const input = object(row.input_snapshot);
    const outputRoot = object(row.result_snapshot);
    const nestedOutput = object(outputRoot.snapshot);
    const output = Object.keys(nestedOutput).length ? nestedOutput : outputRoot;
    if (!confirmedPreparationEvidence(input, output)) continue;

    const barcode = normalizedBarcode(input.barcode || output.barcode);
    if (!barcode) continue;
    const candidates = [
      input.goodsKey,
      input.shoplingGoodsKey,
      input.shoplingProductId,
      output.goodsKey,
      output.shoplingGoodsKey,
      output.shoplingProductId,
      output.a6MatchedShoplingProductId,
    ]
      .map(numericGoodsKey)
      .filter(Boolean);
    if (!candidates.length) continue;
    const values = result.get(barcode) ?? new Set<string>();
    for (const candidate of candidates) values.add(candidate);
    result.set(barcode, values);
  }
  return result;
}

const loadRetryableReport = loadAuthoritativeInventoryStockReport;

async function loadObserveRevalidationBarcodes(
  report: InventoryStockControlReport,
) {
  const candidates = report.rows.filter(
    (row) =>
      row.syncNeeded &&
      row.syncBlocked &&
      row.syncBlockReason === CANONICAL_COVERAGE_BLOCK_REASON,
  );
  if (!candidates.length) return new Set<string>();

  // Observe mode may keep a previously verified approval candidate visible after
  // the short Tail presentation TTL expires. This evidence is NEVER executable:
  // the browser uses a separate fresh execute read immediately before Shopling send.
  const snapshots = await loadLatestInventoryStockSalesTailSnapshots().catch(
    () => new Map(),
  );
  const eligible = new Set<string>();
  for (const row of candidates) {
    const snapshot = snapshots.get(row.resetEventId);
    if (
      !snapshot ||
      snapshot.barcode !== row.barcode ||
      snapshot.resetAt !== row.resetAt
    ) {
      continue;
    }
    const resetMs = Date.parse(row.resetAt);
    const startMs = Date.parse(snapshot.coverageStartAt);
    const endMs = Date.parse(snapshot.coverageEndAt);
    if (
      Number.isFinite(resetMs) &&
      Number.isFinite(startMs) &&
      Number.isFinite(endMs) &&
      startMs <= resetMs &&
      endMs >= resetMs
    ) {
      eligible.add(row.barcode);
    }
  }
  return eligible;
}

function observePresentationReport(
  report: InventoryStockControlReport,
  revalidationBarcodes: Set<string>,
): InventoryStockControlReport {
  if (!revalidationBarcodes.size) return report;
  const rows = report.rows.map((row) => {
    const visibleForApproval =
      revalidationBarcodes.has(row.barcode) &&
      row.syncNeeded &&
      row.syncBlocked &&
      row.syncBlockReason === CANONICAL_COVERAGE_BLOCK_REASON;
    return visibleForApproval
      ? { ...row, syncBlocked: false, syncBlockReason: null }
      : row;
  });
  return {
    ...report,
    rows,
    pendingSyncCount: rows.filter(
      (row) => row.syncNeeded && !row.syncBlocked,
    ).length,
    uncertainSyncCount: rows.filter(
      (row) =>
        row.syncNeeded &&
        row.syncBlocked &&
        row.latestSyncOutcome === "UNCERTAIN",
    ).length,
  };
}

function queueJob(
  row: ExactInventoryAfterReset,
  preparedGoodsKeysByBarcode: Map<string, Set<string>>,
) {
  const goodsKeys = [
    ...new Set([
      ...row.goodsKeys,
      ...(preparedGoodsKeysByBarcode.get(row.barcode) ?? []),
    ]),
  ].sort((left, right) => Number(left) - Number(right));
  return {
    jobId: `stock-sync:${row.barcode}:${row.desiredStatus}:${row.desiredSince}`,
    barcode: row.barcode,
    productName: row.productName,
    productKind: row.productKind,
    modelNo: row.modelNo,
    goodsKeys,
    desiredStatus: row.desiredStatus,
    desiredSince: row.desiredSince,
    exactInventoryQuantity: row.exactInventoryQuantity,
    inventoryQuantityKnown: row.inventoryQuantityKnown !== false,
    manualStatusOnly: row.manualStatusOnly === true,
    resetAt: row.resetAt,
    route:
      row.productKind === "OPTION"
        ? ["SHOPLING_API_OPTION_STATUS", "A21_GOODS_KEY_OPTION_SEND"]
        : ["SHOPLING_API_PRODUCT_STATUS", "A21_GOODS_KEY_PRODUCT_SALE_STATUS"],
  };
}

function semanticQueueIdentity(job: Pick<ReturnType<typeof queueJob>, "barcode" | "productKind" | "desiredStatus" | "desiredSince">) {
  return [
    job.barcode,
    job.productKind,
    job.desiredStatus,
    job.desiredSince,
  ].join(":");
}

export async function GET(request: Request) {
  if (!isSameOriginOpsRequest(request)) return unauthorized();
  return withInventoryReadGuard("queue", async () => {
    const mode = queueMode(request);
    const [{ report: authoritativeReport, tailSalesRefresh }, preparedGoodsKeysByBarcode] =
      await Promise.all([loadRetryableReport(), loadPreparedGoodsKeysByBarcode()]);
    const retransmission =
      await loadShoplingStockRetransmissionState(authoritativeReport);
    const revalidationBarcodes =
      mode === "observe" && authoritativeReport.state === "READY"
        ? await loadObserveRevalidationBarcodes(authoritativeReport)
        : new Set<string>();
    const report =
      mode === "observe"
        ? observePresentationReport(authoritativeReport, revalidationBarcodes)
        : authoritativeReport;

    // Execute mode is fail-closed and only returns currently authoritative jobs.
    // Observe mode may additionally show a stale-Tail approval candidate, but the
    // client never sends it directly: pressing auto-process performs a fresh
    // overview/Tail preflight and then calls this endpoint in execute mode again.
    const queueRows = authoritativeReport.rows.filter(
      (row) =>
        row.syncNeeded &&
        (!row.syncBlocked ||
          (mode === "observe" && revalidationBarcodes.has(row.barcode))),
    );
    const normalJobs = [
      ...new Map(
        queueRows.map((row) => {
          const job = queueJob(row, preparedGoodsKeysByBarcode);
          return [job.jobId, job] as const;
        }),
      ).values(),
    ];
    const currentByBarcode = new Map(
      authoritativeReport.rows.map((row) => [row.barcode, row]),
    );
    const replayJobs = retransmission.replayItems.flatMap((item) => {
      const row = currentByBarcode.get(item.barcode);
      if (!row) return [];
      const job = queueJob(row, preparedGoodsKeysByBarcode);
      return [{
        ...job,
        jobId: item.jobId,
        retransmissionRequestId: item.requestId,
        retransmissionOnly: true,
        ...(item.stockBatchPlan ? {
          stockBatchPlan: item.stockBatchPlan,
          stockBatchDependencies: item.stockBatchDependencies,
          confirmedStockDependencies: item.confirmedStockDependencies,
        } : {}),
        directOperatorCommand: item.directOperatorCommand === true,
      }];
    });
    // A retransmission job and the normal inventory job can describe the exact
    // same Shopling mutation with different job IDs. Keep the audited replay job
    // so its request ledger reaches a terminal state, but never dispatch both.
    // An audited planned job must never return as an unplanned normal job after a partial send.
    const jobsBySemanticIdentity = new Map(normalJobs.map((job) => [semanticQueueIdentity(job), job] as const));
    for (const batch of retransmission.batches) {
      for (const item of batch.items) {
        if (item.stockBatchPlan) jobsBySemanticIdentity.delete(semanticQueueIdentity(item));
      }
    }
    for (const replayJob of replayJobs) {
      jobsBySemanticIdentity.set(semanticQueueIdentity(replayJob), replayJob);
    }
    const jobs = [...jobsBySemanticIdentity.values()];

    return Response.json(
      {
        ok: report.state === "READY",
        report,
        tailSalesRefresh,
        jobs,
        a21Recovery: mode === "execute" ? retransmission.a21Recovery : null,
        retransmission: {
          latest: retransmission.latest,
          replayPendingCount: retransmission.replayItems.length,
        },
        queueMode: mode,
        executionRevalidationRequiredCount:
          mode === "observe" ? revalidationBarcodes.size : 0,
      },
      {
        status: report.state === "READY" ? 200 : 503,
        headers: { "cache-control": "no-store" },
      },
    );
  });
}

export async function POST(request: Request) {
  if (!isSameOriginOpsRequest(request)) return unauthorized();
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const requestedRecoveryAction = text(body.action).toUpperCase();
    if (
      requestedRecoveryAction === KNOWN_TERMINAL_RECOVERY_ACTION ||
      requestedRecoveryAction === LEGACY_KNOWN_TERMINAL_RECOVERY_ACTION
    ) {
      const requestedBarcode = normalizedBarcode(body.barcode);
      const incident =
        KNOWN_TERMINAL_RECOVERY_INCIDENTS[
          requestedBarcode as keyof typeof KNOWN_TERMINAL_RECOVERY_INCIDENTS
        ];
      if (!incident) {
        throw new Error("등록된 Shopling 완료 사고가 아니므로 복구를 차단했습니다.");
      }
      const { report } = await loadRetryableReport();
      if (report.state !== "READY") {
        throw new Error("정확재고 원장이 READY가 아니므로 알려진 완료 결과를 복구할 수 없습니다.");
      }
      const retransmissionRequestId = "retransmissionRequestId" in incident
        ? text(incident.retransmissionRequestId)
        : "";
      let retransmissionItem: Awaited<
        ReturnType<typeof loadShoplingStockRetransmissionState>
      >["latest"]["items"][number] | null = null;
      if (retransmissionRequestId) {
        const retransmission = await loadShoplingStockRetransmissionState(report);
        const incidentBatch = retransmission.batches.find(
          (batch) => batch.requestId === retransmissionRequestId,
        );
        if (
          !incidentBatch ||
          text(body.retransmissionRequestId) !== retransmissionRequestId
        ) {
          throw new Error(`${requestedBarcode} 완료 사고의 재전송 요청번호가 일치하지 않아 복구를 차단했습니다.`);
        }
        const matches = incidentBatch.items.filter(
          (item) =>
            item.jobId === text(body.jobId) &&
            item.barcode === requestedBarcode &&
            item.desiredStatus === "SOLD_OUT" &&
            item.desiredSince === text(body.desiredSince),
        );
        if (matches.length !== 1) {
          throw new Error(`${requestedBarcode} 완료 사고의 재전송 작업이 정확히 1건이 아니므로 복구를 차단했습니다.`);
        }
        retransmissionItem = matches[0];
      }
      const expectedProductKind = retransmissionItem?.productKind || incident.productKind;
      if (!expectedProductKind) {
        throw new Error(`${requestedBarcode} 완료 사고의 상품형태를 확정하지 못해 복구를 차단했습니다.`);
      }
      const identityMatches = report.rows.filter(
        (row) =>
          row.barcode === requestedBarcode &&
          row.productKind === expectedProductKind &&
          row.desiredStatus === "SOLD_OUT" &&
          row.exactInventoryQuantity === 0 &&
          row.inventoryQuantityKnown !== false &&
          row.manualStatusOnly !== true,
      );
      if (identityMatches.length !== 1) {
        throw new Error(
          `${requestedBarcode}의 현재 ${expectedProductKind === "OPTION" ? "옵션" : "단품"}·품절·정확재고 0 작업이 정확히 1건이 아니므로 복구를 차단했습니다.`,
        );
      }
      const row = identityMatches[0];
      const normalJob = queueJob(row, new Map());
      const job = retransmissionItem
        ? { ...normalJob, jobId: retransmissionItem.jobId }
        : normalJob;
      if (
        text(body.jobId) !== job.jobId ||
        requestedBarcode !== job.barcode ||
        text(body.productKind).toUpperCase() !== expectedProductKind ||
        text(body.desiredStatus).toUpperCase() !== "SOLD_OUT" ||
        text(body.desiredSince) !== job.desiredSince
      ) {
        throw new Error(`화면의 ${requestedBarcode} 대기건과 현재 원장 작업이 일치하지 않아 복구를 차단했습니다.`);
      }
      const alreadySucceeded =
        !row.syncNeeded && row.latestSyncOutcome === "SUCCEEDED";
      if (alreadySucceeded && !retransmissionItem) {
        return Response.json(
          {
            ok: true,
            duplicate: true,
            message: `${requestedBarcode} 완료 결과가 이미 원장에 반영되어 있음을 확인했습니다.`,
          },
          { status: 200, headers: { "cache-control": "no-store" } },
        );
      }
      if (retransmissionItem) {
        const startedOrUncertain = ["STARTED", "UNCERTAIN"].includes(
          String(row.latestSyncOutcome || ""),
        );
        const exactKnownStart =
          !("latestSyncAt" in incident) ||
          row.latestSyncAt === incident.latestSyncAt;
        const recoverableReplayStates =
          "allowPendingReplayRecovery" in incident &&
          incident.allowPendingReplayRecovery
          ? ["PENDING", "STARTED", "BLOCKED"]
          : ["STARTED", "BLOCKED"];
        if (
          (!alreadySucceeded && !startedOrUncertain) ||
          !exactKnownStart ||
          !recoverableReplayStates.includes(
            String(retransmissionItem.state || ""),
          )
        ) {
          throw new Error(`${requestedBarcode}이 확인된 STARTED/UNCERTAIN 재전송 사고 상태가 아니므로 완료 결과 복구를 차단했습니다.`);
        }
      } else if (!row.syncNeeded || row.syncBlocked) {
        throw new Error(`${requestedBarcode}이 현재 실행 가능한 대기건이 아니므로 완료 결과 복구를 차단했습니다.`);
      }
      const occurredAt = new Date().toISOString();
      const event = normalizeShoplingStockSyncInput({
        eventId: `${incident.incidentId}:${job.jobId}`,
        jobId: job.jobId,
        barcode: job.barcode,
        productKind: job.productKind,
        modelNo: job.modelNo,
        desiredStatus: job.desiredStatus,
        outcome: "SUCCEEDED",
        occurredAt,
        message:
          `Shopling ${incident.terminalFooter} 이전 운영 창에서 확인한 완료 결과를 재전송 없이 복구 기록했습니다.`,
        evidence: {
          incidentId: incident.incidentId,
          knownTerminalRecovery: true,
          recoveredWithoutShoplingResend: true,
          terminalFooter: incident.terminalFooter,
          ...(retransmissionRequestId ? { retransmissionRequestId } : {}),
          ...("resultCounts" in incident
            ? {
                resultCounts: incident.resultCounts,
                marketFailuresAdvisory: incident.resultCounts.failure > 0,
              }
            : {}),
          exactIdentity: {
            barcode: job.barcode,
            productKind: job.productKind,
            desiredStatus: job.desiredStatus,
            desiredSince: job.desiredSince,
            exactInventoryQuantity: row.exactInventoryQuantity,
          },
        },
      });
      const stored = await storeInventoryOperation({
        operationType: SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE,
        sourceEventId: `shopling-stock-sync:${encodeURIComponent(event.eventId)}`,
        correlationId: `shopling-stock:${event.barcode}`,
        snapshot: event,
      });
      const verification = await loadRetryableReport();
      const verifiedRow = verification.report.rows.find(
        (candidate) => candidate.barcode === requestedBarcode,
      );
      if (
        !verifiedRow ||
        verifiedRow.syncNeeded ||
        verifiedRow.latestSyncOutcome !== "SUCCEEDED"
      ) {
        return Response.json(
          {
            ok: false,
            code: "KNOWN_TERMINAL_RECOVERY_NOT_VISIBLE",
            message:
              `${requestedBarcode} 완료 결과 저장 후 원장 재조회 검증에 실패했습니다. Shopling 재전송 없이 원장 상태를 확인해야 합니다.`,
          },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      return Response.json(
        {
          ok: true,
          duplicate: stored.duplicate,
          event,
          message: stored.duplicate
            ? `${requestedBarcode} 완료 결과가 이미 복구되어 있음을 확인했습니다.`
            : `${requestedBarcode} 완료 결과를 Shopling 재전송 없이 복구하고 원장 재조회를 확인했습니다.`,
        },
        {
          status: stored.duplicate ? 200 : 201,
          headers: { "cache-control": "no-store" },
        },
      );
    }
    const event = normalizeShoplingStockSyncInput({
      eventId: body.eventId,
      jobId: body.jobId,
      barcode: body.barcode,
      productKind: body.productKind,
      modelNo: body.modelNo,
      desiredStatus: body.desiredStatus,
      outcome: body.outcome,
      occurredAt: body.occurredAt,
      message: body.message,
      evidence: body.evidence,
    });
    // The same picking job can be seen by the stock page and by an operator
    // recovering the queue. Only the first durable start may reach the extension.
    const pickingStart = event.outcome === "STARTED" && event.jobId.startsWith("stock-command:unified-command:picking-");
    const stored = await storeInventoryOperation({
      operationType: SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE,
      sourceEventId: pickingStart ? "picking-stock-start:" + event.jobId : `shopling-stock-sync:${encodeURIComponent(event.eventId)}`,
      correlationId: `shopling-stock:${event.barcode}`,
      snapshot: event,
    });
    if (pickingStart && stored.duplicate) {
      return Response.json({ok:false,message:"이 피킹 품절 지시는 이미 시작했습니다. 기존 접수 결과를 확인해 주세요."},{status:409});
    }
    return Response.json(
      {
        ok: true,
        duplicate: stored.duplicate,
        event,
        message: stored.duplicate
          ? "이미 기록한 Shopling 동기화 결과입니다."
          : "Shopling 재고상태 동기화 결과를 저장했습니다.",
      },
      {
        status: stored.duplicate ? 200 : 201,
        headers: { "cache-control": "no-store" },
      },
    );
  } catch (error) {
    return Response.json(
      {
        ok: false,
        code: "SHOPLING_STOCK_SYNC_EVENT_FAILED",
        message:
          error instanceof Error
            ? error.message
            : "Shopling 재고상태 동기화 결과를 저장하지 못했습니다.",
      },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
}
