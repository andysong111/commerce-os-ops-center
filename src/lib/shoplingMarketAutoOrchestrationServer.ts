import { receiptSavedMarketPricesMatch } from "./receiptSeoCycle";
import { updateCardQueue } from "./shoplingCardQueueStore";
import type { ReceiptSeoBudget } from "./receiptSeoPortfolio";
import { createHash, randomBytes } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  listSeoRunJobs,
  patchOwnedSeoRunJobs,
  type SeoRunJobContext,
} from "@/lib/seoRunJobServer";
import {
  marketAutoRunIdSetsEqual,
  marketAutoRunIdSetsOverlap,
  marketOnlyLedgerSafety,
  normalizeMarketAutoRunIds,
  verifiedMarketOnlyUploadJob,
} from "@/lib/shoplingMarketAutoResumePolicy";
import { calculateSeoShoplingProductDbCapacity } from "@/lib/seoShoplingProductDbCapacity";
import { decideMarketAutoReconnect } from "@/lib/shoplingMarketAutoReconnectPolicy";
import {
  extractShoplingA19ProhibitedTerms,
  mergeSeoProhibitedKeywordPolicy,
  shoplingA19EvidenceFingerprint,
} from "@/lib/seoProhibitedKeywordPolicy";

const TABLE = "shopling_market_auto_orchestrations";
const SEO_TABLE = "seo_run_jobs";
const UPLOAD_TABLE = "product_launch_upload_jobs";
const LEDGER_TABLE = "shopling_market_pipeline_ledger";
export const MARKET_AUTO_AGENT_BRIDGE = "shopling-market-auto-agent-v0.1";
const LEASE_SECONDS = 180;
const CHUNK_SIZE = 20;
const LOOKUP_CHUNK_SIZE = 180;
const TERMINAL_STATES = new Set([
  "completed",
  "completed_with_exceptions",
  "exception",
  "cancelled",
]);
const ACTIVE_STATES = [
  "waiting_upload",
  "uploading",
  "market_ready",
  "market_claimed",
  "market_running",
];
const PRODUCT_DB_RESERVING_REGISTRATION_STATES = [
  "queued",
  "submitting",
  "running",
];

type UnknownRecord = Record<string, unknown>;
type AdminClient = NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function array(value: unknown) {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
}

function uniqueIds(value: unknown, limit = 250) {
  return normalizeMarketAutoRunIds(value, limit);
}

function validUuid(value: unknown) {
  const normalized = text(value);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)
    ? normalized
    : "";
}

export function validMarketAutoAgentId(value: unknown) {
  const normalized = text(value);
  return /^[A-Za-z0-9._:-]{12,180}$/.test(normalized) ? normalized : "";
}

export function validMarketAutoToken(value: unknown) {
  const normalized = text(value);
  return /^[A-Za-z0-9_-]{32,180}$/.test(normalized) ? normalized : "";
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function chunks<T>(values: T[], size = LOOKUP_CHUNK_SIZE) {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function handoffToken(value: unknown) {
  const supplied = text(value);
  if (!supplied) return randomBytes(32).toString("base64url");
  const valid = validMarketAutoToken(supplied);
  if (!valid) throw new Error("원클릭 작업 재개 토큰이 올바르지 않습니다.");
  return valid;
}

function leaseIso(seconds = LEASE_SECONDS) {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function registrationJobIds(rows: UnknownRecord[]) {
  return [...new Set(
    rows
      .filter((row) => text(row.registration_status) === "success")
      .map((row) => validUuid(row.registration_job_id))
      .filter(Boolean),
  )];
}

function jobGoodsKeys(job: UnknownRecord) {
  return [...new Set(
    array(record(job.result).rows)
      .map(record)
      .filter((row) => text(row.status) === "success")
      .map((row) => text(row.goods_key || row.goodsKey))
      .filter((key) => /^\d{5,9}$/.test(key)),
  )].slice(0, 6);
}

async function requireAdmin() {
  const supabase = await createSupabaseAdminClient();
  if (!supabase) throw new Error("supabase_admin_unavailable");
  return supabase;
}

async function assertShoplingProductDbCapacityForNewUploads(
  supabase: AdminClient,
  ownerId: string,
  newProductCount: number,
) {
  if (newProductCount <= 0) return;
  const result = await supabase
    .from("seo_shopling_product_db_capacities")
    .select(
      "maximum_product_code_count,used_product_code_count,observation_status,observed_at,source",
    )
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (result.error) {
    throw new Error(
      "Shopling 상품 DB 한도표를 확인하지 못해 새 상품코드 생성을 중단했습니다.",
    );
  }
  const capacity = calculateSeoShoplingProductDbCapacity(result.data);
  if (capacity.blocked) {
    const counts =
      capacity.maximumProductCodeCount === null ||
      capacity.usedProductCodeCount === null
        ? "최신 사용량 미확인"
        : `${capacity.usedProductCodeCount.toLocaleString("ko-KR")} / ${capacity.maximumProductCodeCount.toLocaleString("ko-KR")}`;
    throw new Error(
      `Shopling 상품 DB 신규등록 차단: ${counts}. 기존 goods_key 마켓전송만 진행할 수 있습니다.`,
    );
  }
  const activeResult = await supabase
    .from(SEO_TABLE)
    .select("run_id,registration_status")
    .eq("owner_id", ownerId)
    .in("registration_status", PRODUCT_DB_RESERVING_REGISTRATION_STATES)
    .limit(1000);
  if (activeResult.error) {
    throw new Error(
      "진행 중인 Shopling 신규등록 수를 확인하지 못해 새 상품코드 생성을 중단했습니다.",
    );
  }
  const activeReservationCount = Array.isArray(activeResult.data)
    ? activeResult.data.length
    : 0;
  const remainingSafeProductCount = Math.max(
    0,
    capacity.safeNewProductCount - activeReservationCount,
  );
  if (newProductCount > remainingSafeProductCount) {
    throw new Error(
      `Shopling 상품 DB 안전 여유는 진행 중 작업을 빼면 ${remainingSafeProductCount}개 상품뿐이라 ${newProductCount}개 신규등록을 중단했습니다.`,
    );
  }
}

async function readOrchestrationByTokenHash(
  supabase: AdminClient,
  ownerId: string,
  tokenHash: string,
) {
  const result = await supabase
    .from(TABLE)
    .select("*")
    .eq("owner_id", ownerId)
    .eq("token_hash", tokenHash)
    .limit(1)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return result.data ? record(result.data) : null;
}

/** Recover the exact original handoff after a lost response, even if eligibility has since changed. */
export async function readReceiptMarketHandoff(context: SeoRunJobContext, rawToken: unknown, rawIds: unknown, mode: string) {
  const token = validMarketAutoToken(rawToken);
  if (!token) throw new Error("원래 등록 작업 확인값이 올바르지 않습니다.");
  const db = await requireAdmin();
  const row = await readOrchestrationByTokenHash(db,context.identity.userId,hashToken(token));
  if (!row) return null;
  if (text(record(row.result).mode || "full_pipeline") !== mode || !marketAutoRunIdSetsEqual(row.run_ids,uniqueIds(rawIds))) {
    throw new Error("원래 등록 작업과 입고 상품이 일치하지 않습니다.");
  }
  return {orchestrationId:text(row.id),state:text(row.state),terminal:TERMINAL_STATES.has(text(row.state)),
    activeAgent:!!row.agent_id && Date.parse(text(row.lease_until)) > Date.now(),error:text(row.error_message)};
}

async function assertNoActiveRunOverlap(
  supabase: AdminClient,
  ownerId: string,
  runIds: string[],
) {
  const result = await supabase
    .from(TABLE)
    .select("id,run_ids,state")
    .eq("owner_id", ownerId)
    .in("state", ACTIVE_STATES)
    .order("created_at", { ascending: false })
    .limit(30);
  if (result.error) throw new Error(result.error.message);
  const overlap = (Array.isArray(result.data) ? result.data : [])
    .map(record)
    .find((row) => marketAutoRunIdSetsOverlap(row.run_ids, runIds));
  if (overlap) {
    throw new Error(
      `같은 상품의 마켓전송 작업이 이미 진행 중입니다. 작업번호 ${text(overlap.id).slice(0, 8)}`,
    );
  }
}

async function insertOrRecoverOrchestration(
  supabase: AdminClient,
  ownerId: string,
  tokenHash: string,
  payload: UnknownRecord,
) {
  let lastMessage = "원클릭 작업 생성 실패";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const insertResult = await supabase
      .from(TABLE)
      .insert(payload)
      .select("*")
      .limit(1)
      .maybeSingle();
    if (!insertResult.error && insertResult.data) return record(insertResult.data);
    lastMessage = insertResult.error?.message || lastMessage;
    try {
      const recovered = await readOrchestrationByTokenHash(
        supabase,
        ownerId,
        tokenHash,
      );
      if (recovered) return recovered;
    } catch (error) {
      lastMessage = error instanceof Error ? error.message : lastMessage;
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  throw new Error(lastMessage);
}

async function readByToken(token: string) {
  const supabase = await requireAdmin();
  const result = await supabase
    .from(TABLE)
    .select("*")
    .eq("token_hash", hashToken(token))
    .limit(1)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return { supabase, row: result.data ? record(result.data) : null };
}

async function readSeoRows(supabase: AdminClient, ownerId: string, runIds: string[]) {
  if (!runIds.length) return [] as UnknownRecord[];
  const result = await supabase
    .from(SEO_TABLE)
    .select("run_id,batch_id,model_number,status,registration_status,registration_job_id,error_message,updated_at")
    .eq("owner_id", ownerId)
    .in("run_id", runIds)
    .limit(Math.max(1, runIds.length));
  if (result.error) throw new Error(result.error.message);
  return (Array.isArray(result.data) ? result.data : []).map(record);
}

async function readAutoQueueIntentRunIds(
  supabase: AdminClient,
  ownerId: string,
  runIds: string[],
) {
  if (!runIds.length) return new Set<string>();
  const result = await supabase
    .from(SEO_TABLE)
    .select("run_id,input_payload")
    .eq("owner_id", ownerId)
    .in("run_id", runIds)
    .limit(runIds.length);
  if (result.error) throw new Error(result.error.message);
  return new Set(
    (Array.isArray(result.data) ? result.data : [])
      .map(record)
      .filter(
        (row) => record(row.input_payload).autoQueueShoplingRegistration === true,
      )
      .map((row) => text(row.run_id))
      .filter(Boolean),
  );
}

async function readUploadJobs(
  supabase: AdminClient,
  ownerId: string,
  jobIds: string[],
) {
  if (!jobIds.length) return [] as UnknownRecord[];
  const result = await supabase
    .from(UPLOAD_TABLE)
    .select("id,owner_id,status,result")
    .eq("owner_id", ownerId)
    .in("id", jobIds)
    .limit(jobIds.length);
  if (result.error) throw new Error(result.error.message);
  return (Array.isArray(result.data) ? result.data : []).map(record);
}

async function readMarketLedgerRows(
  supabase: AdminClient,
  ownerId: string,
  goodsKeys: string[],
) {
  const rows: UnknownRecord[] = [];
  for (const goodsKeyChunk of chunks(goodsKeys)) {
    const result = await supabase
      .from(LEDGER_TABLE)
      .select("goods_key,status,market_status")
      .eq("owner_id", ownerId)
      .in("goods_key", goodsKeyChunk)
      .limit(goodsKeyChunk.length);
    if (result.error) throw new Error(result.error.message);
    rows.push(...(Array.isArray(result.data) ? result.data : []).map(record));
  }
  return rows;
}

async function patchOrchestration(supabase: AdminClient, id: string, patch: UnknownRecord) {
  const result = await supabase
    .from(TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .limit(1)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return result.data ? record(result.data) : null;
}

export async function computeMarketSummary(
  supabase: AdminClient,
  ownerId: string,
  seoRows: UnknownRecord[],
) {
  const successfulJobIds = registrationJobIds(seoRows);
  const failedUploadRunIds = seoRows
    .filter((row) => text(row.registration_status) === "failed")
    .map((row) => text(row.run_id))
    .filter(Boolean);
  if (!successfulJobIds.length) {
    return {
      terminal: failedUploadRunIds.length > 0,
      successfulJobIds,
      failedUploadRunIds,
      products: [] as Array<UnknownRecord>,
      completedProducts: 0,
      exceptionProducts: 0,
      busyProducts: 0,
    };
  }

  const jobsResult = await supabase
    .from(UPLOAD_TABLE)
    .select("id,owner_id,status,result")
    .eq("owner_id", ownerId)
    .in("id", successfulJobIds)
    .limit(successfulJobIds.length);
  if (jobsResult.error) throw new Error(jobsResult.error.message);
  const jobs = (Array.isArray(jobsResult.data) ? jobsResult.data : []).map(record);
  const allGoodsKeys = [...new Set(jobs.flatMap(jobGoodsKeys))];
  const ledgerRows: UnknownRecord[] = [];
  if (allGoodsKeys.length) {
    const ledgerResult = await supabase
      .from(LEDGER_TABLE)
      .select("goods_key,status,market_status,registration_review")
      .eq("owner_id", ownerId)
      .in("goods_key", allGoodsKeys)
      .limit(Math.max(6, allGoodsKeys.length));
    if (ledgerResult.error) throw new Error(ledgerResult.error.message);
    ledgerRows.push(...(Array.isArray(ledgerResult.data) ? ledgerResult.data : []).map(record));
  }
  const ledgerByKey = new Map(ledgerRows.map((row) => [text(row.goods_key), row] as const));

  const products = jobs.map((job) => {
    const jobId = text(job.id);
    const goodsKeys = jobGoodsKeys(job);
    const rows = goodsKeys.map((key) => ledgerByKey.get(key)).filter(Boolean) as UnknownRecord[];
    const done = rows.filter((row) =>
      ["sent", "already_registered"].includes(text(row.status)) ||
      ["sent", "already_registered"].includes(text(row.market_status)),
    ).length;
    const confirm = rows.filter((row) =>
      text(row.status) === "confirm_needed" || text(row.market_status) === "confirm_needed",
    ).length;
    const busy = rows.filter((row) =>
      text(row.status) === "claimed" || text(row.market_status) === "submit_armed",
    ).length;
    const pending = rows.filter((row) =>
      text(row.status) === "queued" && text(row.market_status) === "pending",
    ).length;
    const terminal = goodsKeys.length === 6 && rows.length === 6 && done + confirm >= 6 && busy === 0 && pending === 0;
    const registrationChecks = rows.flatMap(row => {
      const review = record(row.registration_review);
      if (!review.state) return [];
      return [{ market: text(review.mall), state: text(review.state), message: text(review.note) }];
    });
    return { jobId, goodsKeys, done, confirm, busy, pending, terminal, registrationChecks };
  });
  const completedProducts = products.filter((row) => row.terminal && row.done === 6).length;
  const exceptionProducts = products.filter((row) => row.terminal && row.done < 6).length;
  const missingJobIds = successfulJobIds.filter((jobId) => !products.some((row) => row.jobId === jobId));
  const busyProducts = products.filter((row) => !row.terminal).length + missingJobIds.length;
  const terminal = products.length === successfulJobIds.length && busyProducts === 0;
  return {
    terminal,
    successfulJobIds,
    failedUploadRunIds,
    products,
    completedProducts,
    exceptionProducts,
    busyProducts,
    missingJobIds,
  };
}

function remainingMarketJobIds(summary: Awaited<ReturnType<typeof computeMarketSummary>>) {
  const unfinished = summary.products
    .filter((row) => row.terminal !== true)
    .map((row) => text(row.jobId))
    .filter(Boolean);
  const missing = Array.isArray(summary.missingJobIds) ? summary.missingJobIds.map(text).filter(Boolean) : [];
  return [...new Set([...unfinished, ...missing])].slice(0, CHUNK_SIZE);
}

async function completeIfTerminal(
  supabase: AdminClient,
  orchestrationId: string,
  summary: Awaited<ReturnType<typeof computeMarketSummary>>,
  currentResult: unknown,
) {
  if (!summary.terminal) return null;
  const previousResult = record(currentResult);
  const previousAudit = record(previousResult.a19Audit);
  if (text(previousAudit.status) !== "completed") {
    const pendingAudit = {
      status: "pending",
      required: true,
      reason: "SHOPLING_A19_POST_MARKET_AUDIT_REQUIRED",
    };
    await patchOrchestration(supabase, orchestrationId, {
      state: "market_ready",
      completed_at: null,
      lease_until: null,
      error_message: "",
      result: { ...previousResult, ...summary, a19Audit: pendingAudit },
    });
    return {
      terminal: false,
      auditRequired: true,
      state: "market_ready",
      summary,
      a19Audit: pendingAudit,
    };
  }
  const state = summary.failedUploadRunIds.length || summary.exceptionProducts
    ? "completed_with_exceptions"
    : "completed";
  const result = { ...previousResult, ...summary, a19Audit: previousAudit };
  await patchOrchestration(supabase, orchestrationId, {
    state,
    completed_at: new Date().toISOString(),
    lease_until: null,
    error_message: state === "completed" ? "" : "일부 Shopling 업로드 또는 마켓 채널이 확인필요로 종료되었습니다.",
    result,
  });
  return {
    terminal: true,
    auditRequired: false,
    state,
    summary,
    a19Audit: previousAudit,
  };
}

function summaryGoodsKeys(
  summary: Awaited<ReturnType<typeof computeMarketSummary>>,
) {
  return [
    ...new Set(
      summary.products.flatMap((product) =>
        Array.isArray(product.goodsKeys)
          ? product.goodsKeys.map(text).filter((value) => /^\d{5,9}$/.test(value))
          : [],
      ),
    ),
  ];
}

function kstDateAt(timestamp: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(timestamp));
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year ?? ""}${byType.month ?? ""}${byType.day ?? ""}`;
}

function validateA19AuditReceipt(rawReceipt: unknown, evidenceCount: number) {
  const receipt = record(rawReceipt);
  const querySubmittedAt = Number(receipt.querySubmittedAt);
  const parsedAt = Number(receipt.parsedAt);
  const checkboxCount = Number(receipt.checkboxCount);
  const failureRowCount = Number(receipt.failureRowCount);
  const now = Date.now();
  const valid =
    receipt.ok === true &&
    text(receipt.pagePath) === "/prodlinkage/goods_mallReg_failList.phtml" &&
    Number(receipt.rowLimit) === 100 &&
    Number.isFinite(querySubmittedAt) &&
    Number.isFinite(parsedAt) &&
    text(receipt.queryDate) === kstDateAt(querySubmittedAt) &&
    parsedAt >= querySubmittedAt &&
    parsedAt - querySubmittedAt <= 120_000 &&
    Math.abs(now - parsedAt) <= 300_000 &&
    Number.isInteger(checkboxCount) &&
    checkboxCount >= evidenceCount &&
    Number.isInteger(failureRowCount) &&
    failureRowCount >= evidenceCount;
  if (!valid) throw new Error("SHOPLING_A19_AUDIT_RECEIPT_INVALID");
  return {
    pagePath: text(receipt.pagePath),
    queryDate: text(receipt.queryDate),
    rowLimit: 100,
    querySubmittedAt,
    parsedAt,
    checkboxCount,
    failureRowCount,
  };
}

async function buildCompletedA19Audit(input: {
  supabase: AdminClient;
  ownerId: string;
  orchestrationId: string;
  summary: Awaited<ReturnType<typeof computeMarketSummary>>;
  rawEvidence: unknown;
  rawReceipt: unknown;
}) {
  const allowedGoodsKeys = summaryGoodsKeys(input.summary);
  const extracted = extractShoplingA19ProhibitedTerms(
    input.rawEvidence,
    allowedGoodsKeys,
  );
  const receipt = validateA19AuditReceipt(
    input.rawReceipt,
    extracted.evidence.length,
  );
  const policy = await mergeSeoProhibitedKeywordPolicy({
    ownerId: input.ownerId,
    terms: extracted.terms,
    source: "shopling-a19-market-transmission-audit",
    sourceReference: input.orchestrationId,
    admin: input.supabase,
  });
  return {
    status: "completed",
    required: true,
    scannedAt: new Date().toISOString(),
    allowedGoodsKeyCount: allowedGoodsKeys.length,
    evidenceRowCount: extracted.evidence.length,
    matchedFailureCount: extracted.matchedEvidence.length,
    extractedTerms: extracted.terms,
    addedTerms: policy.addedTerms,
    policyTermCount: policy.terms.length,
    evidenceFingerprint: shoplingA19EvidenceFingerprint(extracted.evidence),
    receipt,
  };
}

export async function createMarketAutoOrchestration(
  context: SeoRunJobContext,
  rawRunIds: unknown,
  rawHandoffToken?: unknown,
  receiptBudget?: ReceiptSeoBudget,
) {
  const runIds = uniqueIds(rawRunIds);
  if (!runIds.length) throw new Error("원클릭 등록 대상으로 선택할 SEO RUN이 없습니다.");
  const current = await listSeoRunJobs(context, {
    runIds,
    includeArchived: false,
    limit: runIds.length,
  });
  const supabase = await requireAdmin();
  const pendingGenerationIds = current
    .filter(
      (job) =>
        ["queued", "running"].includes(job.status) &&
        job.registration_status === "idle",
    )
    .map((job) => job.run_id);
  const autoQueueIntentRunIds = await readAutoQueueIntentRunIds(
    supabase,
    context.identity.userId,
    pendingGenerationIds,
  );
  const accepted = current.filter(
    (job) =>
      (job.status === "ready" && job.registration_status !== "failed") ||
      (autoQueueIntentRunIds.has(job.run_id) &&
        ["queued", "running"].includes(job.status) &&
        job.registration_status === "idle"),
  );
  if (!accepted.length) {
    throw new Error(
      "FINAL 완료 또는 원클릭 SEO 생성 중 상태의 Shopling 등록 가능 RUN이 없습니다.",
    );
  }

  const queueRunIds = accepted
    .filter(
      (job) =>
        job.status === "ready" && job.registration_status === "idle",
    )
    .map((job) => job.run_id);
  const newlyReservedProductCount = accepted.filter(
    (job) => job.registration_status === "idle",
  ).length;

  const token = handoffToken(rawHandoffToken);
  const tokenHash = hashToken(token);
  await assertShoplingProductDbCapacityForNewUploads(
    supabase,
    context.identity.userId,
    newlyReservedProductCount,
  );
  const acceptedRunIds = accepted.map((job) => job.run_id);
  if (receiptBudget && !marketAutoRunIdSetsEqual(runIds,acceptedRunIds)) throw new Error("입고 상품의 등록 가능 상태가 변경되었습니다. 다시 확인하세요.");
  const batchIds = [...new Set(accepted.map((job) => text(job.batch_id)).filter(Boolean))];
  let inserted = await readOrchestrationByTokenHash(
    supabase,
    context.identity.userId,
    tokenHash,
  );
  if (inserted) {
    if (
      !marketAutoRunIdSetsEqual(inserted.run_ids, acceptedRunIds) ||
      text(record(inserted.result).mode || "full_pipeline") !== "full_pipeline"
    ) {
      throw new Error("같은 재개 토큰이 다른 원클릭 작업에 사용되었습니다.");
    }
  } else {
    await assertNoActiveRunOverlap(
      supabase,
      context.identity.userId,
      acceptedRunIds,
    );
    inserted = await insertOrRecoverOrchestration(
      supabase,
      context.identity.userId,
      tokenHash,
      {
      owner_id: context.identity.userId,
      owner_email: context.identity.email,
      batch_id: batchIds.length === 1 ? batchIds[0] : `mixed-${crypto.randomUUID()}`,
      run_ids: acceptedRunIds,
      token_hash: tokenHash,
      state: accepted.some((job) => job.registration_status === "success") ? "uploading" : "waiting_upload",
      result: {
        mode: "full_pipeline",
        productReservationCount: accepted.filter(job => job.registration_status !== "success").length,
        ...(receiptBudget ? { receiptBudget } : {}),
        requestedCount: runIds.length,
        acceptedCount: acceptedRunIds.length,
      },
    });
  }
  const orchestrationId = text(inserted.id);
  if (TERMINAL_STATES.has(text(inserted.state))) {
    return {
      orchestrationId,
      state: text(inserted.state),
      handoffToken: token,
      requestedCount: runIds.length,
      acceptedCount: acceptedRunIds.length,
      uploadQueuedCount: 0,
      skippedCount: Math.max(0, runIds.length - acceptedRunIds.length),
      needsWorkerWake: false,
      idempotentReplay: true,
    };
  }
  try {
    if (queueRunIds.length) {
      await patchOwnedSeoRunJobs(context, queueRunIds, {
        registration_status: "queued",
        registration_job_id: "",
        registration_request_id: "",
      });
    }
  } catch (error) {
    await patchOrchestration(supabase, orchestrationId, {
      state: "exception",
      completed_at: new Date().toISOString(),
      error_message: error instanceof Error ? error.message : "Shopling 업로드 큐 연결 실패",
    }).catch(() => null);
    throw error;
  }
  return {
    orchestrationId,
    state: text(inserted.state) || "waiting_upload",
    handoffToken: token,
    requestedCount: runIds.length,
    acceptedCount: acceptedRunIds.length,
    uploadQueuedCount: queueRunIds.length,
    skippedCount: Math.max(0, runIds.length - acceptedRunIds.length),
    needsWorkerWake: queueRunIds.length > 0 || accepted.some((job) => ["submitting", "queued", "running"].includes(job.registration_status)),
  };
}

export async function createMarketOnlyOrchestration(
  context: SeoRunJobContext,
  rawRunIds: unknown,
  rawHandoffToken: unknown,
  receiptBudget?: ReceiptSeoBudget,
) {
  const runIds = uniqueIds(rawRunIds);
  if (!runIds.length) throw new Error("마켓전송만 재개할 SEO RUN이 없습니다.");
  const token = handoffToken(rawHandoffToken);
  const tokenHash = hashToken(token);
  const supabase = await requireAdmin();

  const existing = await readOrchestrationByTokenHash(
    supabase,
    context.identity.userId,
    tokenHash,
  );
  if (existing) {
    if (
      !marketAutoRunIdSetsEqual(existing.run_ids, runIds) ||
      text(record(existing.result).mode) !== "market_only"
    ) {
      throw new Error("같은 재개 토큰이 다른 마켓전송 작업에 사용되었습니다.");
    }
    return {
      orchestrationId: text(existing.id),
      state: text(existing.state),
      handoffToken: token,
      requestedCount: runIds.length,
      acceptedCount: runIds.length,
      uploadQueuedCount: 0,
      skippedCount: 0,
      needsWorkerWake: false,
      marketOnly: true,
      idempotentReplay: true,
    };
  }

  const current = await listSeoRunJobs(context, {
    runIds,
    includeArchived: false,
    limit: runIds.length,
  });
  const accepted = current.filter(
    (job) => job.status === "ready" && job.registration_status === "success",
  );
  if (accepted.length !== runIds.length) {
    throw new Error(
      `마켓전송만 재개 조건을 충족한 상품은 ${accepted.length}/${runIds.length}개입니다. Shopling 등록 성공·재조회 완료 건만 가능합니다.`,
    );
  }
  const jobIds = accepted
    .map((job) => validUuid(job.registration_job_id))
    .filter(Boolean);
  if (jobIds.length !== accepted.length || new Set(jobIds).size !== accepted.length) {
    throw new Error("Shopling 등록 성공 작업번호가 빠졌거나 중복되어 재개를 중단했습니다.");
  }
  const uploadJobs = await readUploadJobs(
    supabase,
    context.identity.userId,
    jobIds,
  );
  const verifiedJobs = uploadJobs
    .map(verifiedMarketOnlyUploadJob)
    .filter((job): job is NonNullable<typeof job> => Boolean(job));
  if (verifiedJobs.length !== accepted.length) {
    throw new Error(
      `Shopling 실상품 재조회까지 검증된 작업은 ${verifiedJobs.length}/${accepted.length}개입니다. 검증되지 않은 상품은 전송하지 않습니다.`,
    );
  }
  const verifiedJobIds = new Set(verifiedJobs.map((job) => job.jobId));
  if (jobIds.some((jobId) => !verifiedJobIds.has(jobId))) {
    throw new Error("선택한 Shopling 등록 작업과 실상품 재조회 결과가 일치하지 않습니다.");
  }
  const goodsKeys = verifiedJobs.flatMap((job) => job.goodsKeys);
  if (new Set(goodsKeys).size !== accepted.length * 6) {
    throw new Error("상품 간 goods_key가 중복되어 마켓전송만 재개를 중단했습니다.");
  }
  const ledgerRows = await readMarketLedgerRows(
    supabase,
    context.identity.userId,
    goodsKeys,
  );
  const ledgerSafety = marketOnlyLedgerSafety(goodsKeys, ledgerRows);
  if (!ledgerSafety.safe) {
    throw new Error(
      `이미 처리 중이거나 확인이 필요한 마켓전송 ${ledgerSafety.busyCount + ledgerSafety.blockedCount}건이 있어 중복 전송을 막았습니다.`,
    );
  }
  if (ledgerSafety.allCompleted) {
    throw new Error("선택한 상품은 이미 모든 마켓전송이 완료되었습니다.");
  }

  await assertNoActiveRunOverlap(
    supabase,
    context.identity.userId,
    runIds,
  );
  const batchIds = [...new Set(accepted.map((job) => text(job.batch_id)).filter(Boolean))];
  const inserted = await insertOrRecoverOrchestration(
    supabase,
    context.identity.userId,
    tokenHash,
    {
      owner_id: context.identity.userId,
      owner_email: context.identity.email,
      batch_id: batchIds.length === 1 ? batchIds[0] : `mixed-market-only-${crypto.randomUUID()}`,
      run_ids: runIds,
      token_hash: tokenHash,
      state: "market_ready",
      result: {
        mode: "market_only",
        ...(receiptBudget ? { receiptBudget } : {}),
        requestedCount: runIds.length,
        acceptedCount: runIds.length,
        verifiedProductCount: verifiedJobs.length,
        verifiedGoodsKeyCount: goodsKeys.length,
        marketPendingCount: ledgerSafety.pendingCount,
        marketCompletedCount: ledgerSafety.completedCount,
      },
    },
  );
  return {
    orchestrationId: text(inserted.id),
    state: text(inserted.state) || "market_ready",
    handoffToken: token,
    requestedCount: runIds.length,
    acceptedCount: runIds.length,
    uploadQueuedCount: 0,
    skippedCount: 0,
    verifiedGoodsKeyCount: goodsKeys.length,
    needsWorkerWake: false,
    marketOnly: true,
  };
}

export async function listMarketAutoOrchestrations(ownerId: string) {
  const supabase = await requireAdmin();
  const result = await supabase
    .from(TABLE)
    .select("id,batch_id,run_ids,state,agent_id,lease_until,heartbeat_at,market_started_at,completed_at,error_message,result,created_at,updated_at")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false })
    .limit(12);
  if (result.error) throw new Error(result.error.message);
  return Array.isArray(result.data) ? result.data : [];
}

export async function reconnectMarketAutoOrchestration(
  context: SeoRunJobContext,
  rawOrchestrationId: unknown,
  rawHandoffToken: unknown,
) {
  const orchestrationId = validUuid(rawOrchestrationId);
  if (!orchestrationId) {
    throw new Error("재연결할 원클릭 작업번호가 올바르지 않습니다.");
  }
  const token = handoffToken(rawHandoffToken);
  const supabase = await requireAdmin();
  const result = await supabase
    .from(TABLE)
    .select("*")
    .eq("owner_id", context.identity.userId)
    .eq("id", orchestrationId)
    .limit(1)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new Error("재연결할 원클릭 작업을 찾지 못했습니다.");

  const row = record(result.data);
  const decision = decideMarketAutoReconnect({
    state: text(row.state),
    agentId: text(row.agent_id),
    leaseUntil: text(row.lease_until),
  });
  const runIds = uniqueIds(row.run_ids);

  if (decision.terminal) {
    return {
      orchestrationId,
      state: decision.nextState,
      terminal: true,
      needsHandoff: false,
      runIds,
    };
  }
  if (decision.activeAgent) {
    return {
      orchestrationId,
      state: decision.nextState,
      terminal: false,
      activeAgent: true,
      needsHandoff: false,
      runIds,
    };
  }
  if (!decision.reconnectAllowed) {
    throw new Error(`재연결할 수 없는 원클릭 상태입니다: ${text(row.state) || "UNKNOWN"}`);
  }

  const patch: UnknownRecord = {
    token_hash: hashToken(token),
  };
  if (decision.nextState !== text(row.state)) {
    patch.state = decision.nextState;
    patch.agent_id = "";
    patch.lease_until = null;
  }
  let updateQuery = supabase
    .from(TABLE)
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("owner_id", context.identity.userId)
    .eq("id", orchestrationId)
    .eq("state", text(row.state));
  const previousLeaseUntil = row.lease_until;
  updateQuery = previousLeaseUntil == null
    ? updateQuery.is("lease_until", null)
    : updateQuery.eq("lease_until", previousLeaseUntil);
  const updated = await updateQuery
    .select("id")
    .limit(1)
    .maybeSingle();
  if (updated.error) throw new Error(updated.error.message);
  if (!updated.data) {
    throw new Error("원클릭 작업 상태가 방금 변경되어 다음 자동 재연결에서 다시 확인합니다.");
  }
  return {
    orchestrationId,
    state: decision.nextState,
    terminal: false,
    activeAgent: false,
    needsHandoff: true,
    handoffToken: token,
    runIds,
  };
}

// Browser cards may not create or release this server-owned type or ID through the public endpoint.
function marketCardTurn(orchestrationId: string, action: "take" | "leave") {
  const id = "market:" + orchestrationId;
  return updateCardQueue({ id, key: id, secret: id, label: "SEO 마켓 전송", kind: "market", action });
}

async function receiptPriceReadbackState(db: AdminClient, ownerId: string, jobIds: string[], runIds: string[], createdAt: string) {
  const uploads = await db.from(UPLOAD_TABLE).select("id,launch_item_id,payload,result,completed_at")
    .eq("owner_id", ownerId).in("id", jobIds);
  if (uploads.error) throw Error(uploads.error.message);
  const jobs = array(uploads.data).map(record);
  if (jobs.length !== jobIds.length) return "hold";
  const items = await db.from("product_launch_items").select("item_id,policy:item_payload->pricePolicy")
    .eq("owner_id", ownerId).in("item_id", jobs.map(job => text(job.launch_item_id)));
  if (items.error) throw Error(items.error.message);
  const policies = new Map(array(items.data).map(record).map(item => [text(item.item_id), record(item.policy)]));
  let pending = false;
  for (const job of jobs) {
    const payload = record(job.payload);
    const policy = policies.get(text(job.launch_item_id)) ?? {};
    if (!runIds.includes(text(payload.receiptRunId))) return "hold";
    if (receiptSavedMarketPricesMatch(payload, record(job.result), policy)) continue;
    const completedAt = Date.parse(text(job.completed_at || createdAt));
    if (policy.status === "failed" || policy.status === "success" || !Number.isFinite(completedAt) ||
        Date.now() - completedAt > 30 * 60_000) return "hold";
    pending = true;
  }
  return pending ? "pending" : "verified";
}

export async function pollMarketAutoAgent(token: string, agentId: string) {
  const found = await readByToken(token);
  if (!found.row) throw new Error("market_auto_token_not_found");
  const row = found.row;
  const orchestrationId = text(row.id);
  const state = text(row.state);
  if (TERMINAL_STATES.has(state)) {
    await marketCardTurn(orchestrationId, "leave");
    return { terminal: true, ready: false, state, orchestrationId, result: record(row.result) };
  }
  const ownerId = text(row.owner_id);
  const runIds = uniqueIds(row.run_ids);
  const seoRows = await readSeoRows(found.supabase, ownerId, runIds);
  const generationFailedRunIds = seoRows
    .filter((job) => ["failed", "cancelled"].includes(text(job.status)))
    .map((job) => text(job.run_id))
    .filter(Boolean);
  const pendingUploads = seoRows.filter(
    (job) =>
      !["failed", "cancelled"].includes(text(job.status)) &&
      !["success", "failed"].includes(text(job.registration_status)),
  );
  const successfulJobIds = registrationJobIds(seoRows);
  const failedUploadRunIds = [
    ...new Set([
      ...generationFailedRunIds,
      ...seoRows
        .filter((job) => text(job.registration_status) === "failed")
        .map((job) => text(job.run_id))
        .filter(Boolean),
    ]),
  ];
  if (pendingUploads.length) {
    if (!["market_claimed", "market_running"].includes(state)) {
      await patchOrchestration(found.supabase, orchestrationId, {
        state: successfulJobIds.length ? "uploading" : "waiting_upload",
        result: { ...record(row.result), uploadReadyCount: successfulJobIds.length, uploadPendingCount: pendingUploads.length, failedUploadRunIds },
      });
    }
    return {
      terminal: false,
      ready: false,
      state: "uploading",
      orchestrationId,
      uploadReadyCount: successfulJobIds.length,
      uploadPendingCount: pendingUploads.length,
      failedUploadRunIds,
    };
  }

  if (!row.market_started_at && successfulJobIds.length && runIds.some(id => id.startsWith("seo-run-receipt-cycle-"))) {
    const prices = await receiptPriceReadbackState(found.supabase, ownerId, successfulJobIds, runIds, text(row.created_at));
    if (prices === "hold") {
      await patchOrchestration(found.supabase, orchestrationId, {
        state: "exception", completed_at: new Date().toISOString(),
        error_message: "이번 회차의 원래 가격 저장 결과에서 입고 옵션별 마켓 정책가를 확인해야 합니다.",
      });
      return { terminal: true, ready: false, state: "exception", orchestrationId, reason: "receipt_mall_price_readback" };
    }
    if (prices === "pending") return { terminal: false, ready: false, state: "uploading", orchestrationId, reason: "receipt_mall_price_readback" };
  }
  const turn = await marketCardTurn(orchestrationId, "take");
  if (turn.state !== "active") {
    return { ready: false, terminal: false, busy: true, state, orchestrationId, queuePosition: turn.position };
  }
  const summary = await computeMarketSummary(found.supabase, ownerId, seoRows);
  const completed = await completeIfTerminal(
    found.supabase,
    orchestrationId,
    summary,
    row.result,
  );
  if (completed) {
    if (completed.auditRequired) {
      return {
        ready: false,
        auditReady: true,
        orchestrationId,
        ...completed,
      };
    }
    await marketCardTurn(orchestrationId, "leave");
    return { ready: false, orchestrationId, ...completed };
  }
  if (!successfulJobIds.length) {
    await patchOrchestration(found.supabase, orchestrationId, {
      state: "exception",
      completed_at: new Date().toISOString(),
      error_message: "마켓전송 가능한 Shopling 업로드 성공 건이 없습니다.",
      result: { ...record(row.result), ...summary },
    });
    await marketCardTurn(orchestrationId, "leave");
    return { terminal: true, ready: false, state: "exception", orchestrationId, result: summary };
  }

  const jobIds = remainingMarketJobIds(summary);
  if (!jobIds.length) {
    return { terminal: false, ready: false, state: "market_ready", orchestrationId, result: summary };
  }
  const leaseUntil = Date.parse(text(row.lease_until));
  const leaseActive = Number.isFinite(leaseUntil) && leaseUntil > Date.now();
  const currentAgent = text(row.agent_id);
  if (leaseActive && currentAgent && currentAgent !== agentId) {
    return { terminal: false, ready: false, busy: true, state, orchestrationId };
  }
  await patchOrchestration(found.supabase, orchestrationId, {
    state: state === "market_running" ? "market_running" : "market_claimed",
    agent_id: agentId,
    lease_until: leaseIso(),
    heartbeat_at: new Date().toISOString(),
    market_started_at: row.market_started_at || new Date().toISOString(),
    result: { ...record(row.result), ...summary },
  });
  return {
    terminal: false,
    ready: true,
    resume: ["market_claimed", "market_running"].includes(state),
    state: "market_claimed",
    orchestrationId,
    jobIds,
    failedUploadRunIds,
    leaseSeconds: LEASE_SECONDS,
  };
}

export async function heartbeatMarketAutoAgent(token: string, agentId: string) {
  const found = await readByToken(token);
  if (!found.row) throw new Error("market_auto_token_not_found");
  const row = found.row;
  const state = text(row.state);
  if (TERMINAL_STATES.has(state)) return { terminal: true, state, orchestrationId: text(row.id) };
  const leaseUntil = Date.parse(text(row.lease_until));
  const currentAgent = text(row.agent_id);
  if (currentAgent && currentAgent !== agentId && Number.isFinite(leaseUntil) && leaseUntil > Date.now()) {
    throw new Error("market_auto_agent_lease_mismatch");
  }
  await patchOrchestration(found.supabase, text(row.id), {
    state: "market_running",
    agent_id: agentId,
    lease_until: leaseIso(),
    heartbeat_at: new Date().toISOString(),
    market_started_at: row.market_started_at || new Date().toISOString(),
  });
  return { terminal: false, state: "market_running", orchestrationId: text(row.id), leaseSeconds: LEASE_SECONDS };
}

export async function reportMarketAutoAgent(
  token: string,
  agentId: string,
  rawA19Evidence?: unknown,
  rawA19AuditReceipt?: unknown,
) {
  const found = await readByToken(token);
  if (!found.row) throw new Error("market_auto_token_not_found");
  const row = found.row;
  const leaseUntil = Date.parse(text(row.lease_until));
  const currentAgent = text(row.agent_id);
  if (currentAgent && currentAgent !== agentId && Number.isFinite(leaseUntil) && leaseUntil > Date.now()) {
    throw new Error("market_auto_agent_lease_mismatch");
  }
  const seoRows = await readSeoRows(found.supabase, text(row.owner_id), uniqueIds(row.run_ids));
  const summary = await computeMarketSummary(found.supabase, text(row.owner_id), seoRows);
  let currentResult: UnknownRecord = record(row.result);
  if (summary.terminal && Array.isArray(rawA19Evidence)) {
    const a19Audit = await buildCompletedA19Audit({
      supabase: found.supabase,
      ownerId: text(row.owner_id),
      orchestrationId: text(row.id),
      summary,
      rawEvidence: rawA19Evidence,
      rawReceipt: rawA19AuditReceipt,
    });
    currentResult = { ...currentResult, a19Audit };
  }
  const completed = await completeIfTerminal(
    found.supabase,
    text(row.id),
    summary,
    currentResult,
  );
  if (completed) {
    if (completed.terminal) await marketCardTurn(text(row.id), "leave");
    return { orchestrationId: text(row.id), ...completed };
  }
  await patchOrchestration(found.supabase, text(row.id), {
    state: "market_ready",
    agent_id: agentId,
    lease_until: null,
    heartbeat_at: new Date().toISOString(),
    result: { ...record(row.result), ...summary },
  });
  return { terminal: false, state: "market_ready", orchestrationId: text(row.id), result: summary };
}
