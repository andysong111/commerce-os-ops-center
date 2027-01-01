import { withSeoUsage, usageCheckpoint } from "./seoKeywordUsage.ts";
import { EXPECTED_MALL_TITLE_COUNT } from "@/lib/productGroupMarketRegistry";
import { loadSeoBulkShoplingSource } from "@/lib/seoBulkShoplingSource";
import { normalizeSeoBulkCollectionMode, seoBulkSourceLabel } from "@/lib/seoBulkSourceFallback";
import {
  KEYWORD_ELON_V2_DEFAULT_CUTOFF,
  compactKeywordElonKey,
  uniqueKeywordElonCanonical,
  type KeywordElonCandidate,
  type KeywordElonDiscovery,
  type KeywordElonIdentity,
  type KeywordElonSourceDraft,
  type KeywordElonTitleResult,
} from "@/lib/keywordEngineElonLabV2";
import {
  collectKeywordElonBulkSource,
  composeKeywordElonBulkFinal,
  type KeywordElonBulkComposeInput,
  type KeywordElonBulkFinalInput,
} from "@/lib/keywordEngineElonBulkFinal";
import {
  buildSafeBulkKeywordRecoveryCandidates,
  generateSafeBulkKeywordSupplements,
} from "@/lib/keywordEngineElonBulkKeywordRecovery";
import { discoverKeywordElonCandidatesResilient } from "@/lib/keywordEngineElonLabV2Discovery";
import {
  mergeKeywordElonCandidates,
  mergeKeywordElonDiscovery,
} from "@/lib/keywordEngineElonLabV2Merge";
import { scoreKeywordElonCandidatesBatched } from "@/lib/keywordEngineElonLabV2Scoring";
import {
  analyzeKeywordElonIdentity,
  generateKeywordElonTitle,
} from "@/lib/keywordEngineElonLabV2Server";
import { expandKeywordElonFromPassing } from "@/lib/keywordEngineElonLabV2Step3";
import { filterKeywordElonProhibitedKeywords } from "@/lib/keywordEngineElonLabV2Step4";
import {
  normalizeKeywordElonSelectionThresholds,
  selectKeywordElonStep4Union,
} from "@/lib/keywordEngineElonLabV2Selection";
import {
  claimNextSeoRunJob,
  isSeoRunLeaseLostError,
  patchClaimedSeoRunJob,
  type SeoRunJobRow,
} from "@/lib/seoRunJobServer";
import {
  buildSeoRunAutoRegistrationPatch,
  shouldAutoQueueShoplingRegistration,
} from "@/lib/seoRunOneClickRegistration";
import {
  getProductLaunchAdminConfig,
  type ProductLaunchAdminConfig,
} from "@/lib/productLaunchTrackerServer";
import {
  buildSeoRequiredExpansionSeeds,
  normalizeSeoRequiredKeywords,
} from "@/lib/seoRequiredKeywords";

const SEO_RUN_LEASE_SECONDS = 420;
const SEO_RUN_EXPANSION_ROUNDS = 3;
const SEO_RUN_DEFAULT_TIME_BUDGET_MS = 240_000;
const SEO_RUN_MAX_JOBS_PER_TICK = 2;

type UnknownRecord = Record<string, unknown>;
type Step4FilterResult = {
  allowedCount: number;
  removedCount: number;
  allowedKeys: string[];
  removedKeys: string[];
  decisions: unknown[];
  warnings?: string[];
};

type SeoRunProcessResult = {
  runId: string;
  status: SeoRunJobRow["status"];
  stage: SeoRunJobRow["stage"];
  error?: string;
  autoQueuedShoplingRegistration: boolean;
};

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

function stringList(value: unknown, limit = 2000) {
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

function requireObject<T>(value: unknown, label: string): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} 체크포인트가 없습니다.`);
  }
  return value as T;
}

function requireCandidates(value: unknown, label: string) {
  if (!Array.isArray(value)) throw new Error(`${label} 후보 체크포인트가 없습니다.`);
  return value as KeywordElonCandidate[];
}

function inputFromJob(job: SeoRunJobRow) {
  const input = record(job.input_payload);
  const requiredKeywords = normalizeSeoRequiredKeywords({
    titleKeywords: input.requiredTitleKeywords,
    searchKeywords: input.requiredSearchKeywords,
  });
  const result: KeywordElonBulkFinalInput = {
    launchItemId: text(input.launchItemId) || job.launch_item_id,
    modelNumber: text(input.modelNumber) || job.model_number,
    productName: text(input.productName) || job.product_name,
    sourceUrl: text(input.sourceUrl) || job.source_url,
    shoplingGoodsKeys: stringList(input.shoplingGoodsKeys, 40),
    optionText: text(input.optionText),
    supportingText: text(input.supportingText),
    mallTitleCategory: text(input.mallTitleCategory),
    customBlockedTerms: stringList(input.customBlockedTerms, 200),
    requiredTitleKeywords: requiredKeywords.titleKeywords,
    requiredSearchKeywords: requiredKeywords.searchKeywords,
    variationSeed: text(input.variationSeed) || job.run_id,
    excludedMallTitles: stringList(input.excludedMallTitles, 1200),
  };
  if (!result.launchItemId) {
    throw new Error("SEO RUN 입력에 상품 ID가 없습니다.");
  }
  return result;
}

function seedRows(candidates: KeywordElonCandidate[]) {
  return uniqueKeywordElonCanonical(
    candidates
      .filter(
        (row) =>
          row.safetyPass && row.qualityScore >= KEYWORD_ELON_V2_DEFAULT_CUTOFF,
      )
      .sort(
        (a, b) =>
          b.qualityScore - a.qualityScore ||
          (b.totalSearch ?? -1) - (a.totalSearch ?? -1),
      )
      .map((row) => row.searchKeyword || row.searchKey || row.keyword),
    8,
  );
}

function blockedKeysFromFilter(result: Step4FilterResult) {
  return (Array.isArray(result.decisions) ? result.decisions : [])
    .map(record)
    .filter((row) => row.blocked === true)
    .map((row) => text(row.searchKey) || text(row.keyword))
    .filter(Boolean);
}

function nextLease() {
  return new Date(Date.now() + SEO_RUN_LEASE_SECONDS * 1000).toISOString();
}

function retryableError(error: unknown) {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return [
    "timeout",
    "timed out",
    "aborted",
    "fetch failed",
    "network",
    "econnreset",
    "econnrefused",
    "429",
    "502",
    "503",
    "504",
    "temporar",
    "rate limit",
    "schema cache",
    "pgrst002",
  ].some((token) => message.includes(token));
}

function retryDelayMs(attemptCount: number) {
  return Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, attemptCount - 1));
}

function minimumStageStartBudgetMs(stage: SeoRunJobRow["stage"]) {
  return {
    collect_source: 110_000,
    analyze_identity: 70_000,
    discover_keywords: 130_000,
    score_keywords: 190_000,
    expand_keywords: 190_000,
    filter_keywords: 100_000,
    generate_title: 75_000,
    compose_final: 100_000,
    completed: 0,
  }[stage];
}

async function composeFinalWithRecovery(input: KeywordElonBulkComposeInput) {
  try {
    return composeKeywordElonBulkFinal(input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !/FINAL 검색어가 10개가 아닙니다|상품명용 우수 키워드가 부족합니다|검증 키워드만으로 .*상품명 .*만들 수 없습니다|쇼핑몰별 상품명이 \d+개가 아닙니다/.test(
        message,
      )
    ) {
      throw error;
    }

    const supplementalSearchKeywords =
      await generateSafeBulkKeywordSupplements({
        identity: input.identity,
        source: input.source,
        productName: input.productName,
        customBlockedTerms: input.customBlockedTerms ?? [],
      });
    if (!supplementalSearchKeywords.length) throw error;

    return composeKeywordElonBulkFinal({
      ...input,
      supplementalSearchKeywords,
    });
  }
}

async function checkpoint(
  config: ProductLaunchAdminConfig,
  job: SeoRunJobRow,
  workerId: string,
  patch: Record<string, unknown>,
) {
  return patchClaimedSeoRunJob(config, job.run_id, workerId, {
    ...patch,
    checkpoint_payload: usageCheckpoint(record(patch.checkpoint_payload ?? job.checkpoint_payload)),
    error_message: "",
    lease_until: nextLease(),
  });
}

async function executeStage(
  config: ProductLaunchAdminConfig,
  job: SeoRunJobRow,
  workerId: string,
): Promise<SeoRunJobRow> {
  const input = inputFromJob(job);
  const state = record(job.checkpoint_payload);

  if (job.stage === "collect_source") {
    const collected = await collectKeywordElonBulkSource(input, loadSeoBulkShoplingSource);
    return checkpoint(config, job, workerId, {
      stage: "analyze_identity",
      stage_index: 1,
      progress_percent: 10,
      message: `${seoBulkSourceLabel(collected.mode)} 수집 완료 · 상품 정체성 분석 대기`,
      checkpoint_payload: {
        ...state,
        source: collected.source,
        collectionMode: collected.mode,
      },
    });
  }

  const source = requireObject<KeywordElonSourceDraft>(state.source, "원본 수집");
  const collectionMode = normalizeSeoBulkCollectionMode(state.collectionMode);

  if (job.stage === "analyze_identity") {
    const identity = await analyzeKeywordElonIdentity(source);
    return checkpoint(config, job, workerId, {
      stage: "discover_keywords",
      stage_index: 2,
      progress_percent: 22,
      message: "STEP 1 정체성 분석 완료 · 시장어 발굴 대기",
      checkpoint_payload: { ...state, identity },
    });
  }

  const identity = requireObject<KeywordElonIdentity>(
    state.identity,
    "STEP 1 정체성",
  );

  if (job.stage === "discover_keywords") {
    const discovery = await discoverKeywordElonCandidatesResilient(
      source,
      identity,
    );
    return checkpoint(config, job, workerId, {
      stage: "score_keywords",
      stage_index: 3,
      progress_percent: 35,
      message: `STEP 2 시장어 ${discovery.candidates.length}개 발굴 완료 · 점수화 대기`,
      checkpoint_payload: { ...state, discovery },
    });
  }

  const discovery = requireObject<KeywordElonDiscovery>(
    state.discovery,
    "STEP 2 시장어",
  );

  if (job.stage === "score_keywords") {
    const scored = await scoreKeywordElonCandidatesBatched({
      source,
      identity,
      discovery,
      shoplingCategory: text(input.mallTitleCategory),
    });
    return checkpoint(config, job, workerId, {
      stage: "expand_keywords",
      stage_index: 4,
      progress_percent: 48,
      message: `STEP 2 후보 ${scored.candidates.length}개 점수화 완료 · 확장 round 1 대기`,
      checkpoint_payload: {
        ...state,
        candidates: scored.candidates,
        expansionRound: 1,
      },
    });
  }

  let candidates = requireCandidates(state.candidates, "STEP 2 점수화");

  if (job.stage === "expand_keywords") {
    const round = Math.max(1, Math.floor(Number(state.expansionRound) || 1));
    if (round > SEO_RUN_EXPANSION_ROUNDS) {
      return checkpoint(config, job, workerId, {
        stage: "filter_keywords",
        stage_index: 5,
        progress_percent: 70,
        message: "STEP 3 확장 완료 · 금지키워드 검사 대기",
      });
    }
    const seeds = buildSeoRequiredExpansionSeeds(
      input.requiredTitleKeywords,
      seedRows(candidates),
    );
    if (!seeds.length) {
      return checkpoint(config, job, workerId, {
        stage: "filter_keywords",
        stage_index: 5,
        progress_percent: 70,
        message: "STEP 3 확장 seed 없음 · 금지키워드 검사 대기",
        checkpoint_payload: {
          ...state,
          expansionRound: SEO_RUN_EXPANSION_ROUNDS + 1,
        },
      });
    }

    const expanded = await expandKeywordElonFromPassing({
      identity,
      seedKeywords: seeds,
      existingDiscovery: discovery,
      existingCandidates: candidates,
      round,
    });
    let nextDiscovery = discovery;
    if (expanded.newCandidateCount && expanded.discovery.candidates.length) {
      const scored = await scoreKeywordElonCandidatesBatched({
        source,
        identity,
        discovery: expanded.discovery,
        shoplingCategory: text(input.mallTitleCategory),
      });
      candidates = mergeKeywordElonCandidates(candidates, scored.candidates);
      nextDiscovery = mergeKeywordElonDiscovery(discovery, expanded.discovery);
    }
    const nextRound = round + 1;
    return checkpoint(config, job, workerId, {
      stage: nextRound > SEO_RUN_EXPANSION_ROUNDS ? "filter_keywords" : "expand_keywords",
      stage_index: nextRound > SEO_RUN_EXPANSION_ROUNDS ? 5 : 4,
      progress_percent: Math.min(70, 48 + round * 7),
      message:
        nextRound > SEO_RUN_EXPANSION_ROUNDS
          ? `STEP 3 round ${round} 완료 · 금지키워드 검사 대기`
          : `STEP 3 round ${round} 완료 · round ${nextRound} 대기`,
      checkpoint_payload: {
        ...state,
        discovery: nextDiscovery,
        candidates,
        expansionRound: nextRound,
      },
    });
  }

  if (job.stage === "filter_keywords") {
    let finalCandidates = selectKeywordElonStep4Union(
      candidates,
      normalizeKeywordElonSelectionThresholds(),
    );
    let lowDemandFallback = false;
    if (!finalCandidates.length) {
      const supplements = await generateSafeBulkKeywordSupplements({
        identity,
        source,
        productName: input.productName,
        customBlockedTerms: input.customBlockedTerms ?? [],
      });
      finalCandidates = buildSafeBulkKeywordRecoveryCandidates(supplements);
      lowDemandFallback = finalCandidates.length > 0;
      if (!finalCandidates.length) {
        throw new Error("STEP 4에 전달할 월검색량/정확성 통과 후보가 없습니다.");
      }
      candidates = mergeKeywordElonCandidates(candidates, finalCandidates);
    }
    const filterResult = await filterKeywordElonProhibitedKeywords({
      identity,
      candidates: finalCandidates,
      customBlockedTerms: input.customBlockedTerms ?? [],
    });
    const allowedSet = new Set(
      stringList(filterResult.allowedKeys).map(compactKeywordElonKey),
    );
    const allowedCandidates = finalCandidates.filter((candidate) =>
      allowedSet.has(
        compactKeywordElonKey(
          candidate.searchKeyword || candidate.searchKey || candidate.keyword,
        ),
      ),
    );
    if (!allowedCandidates.length) {
      throw new Error("금지키워드 제거 후 사용할 SEO 재료가 없습니다.");
    }
    return checkpoint(config, job, workerId, {
      stage: "generate_title",
      stage_index: 6,
      progress_percent: 78,
      message: lowDemandFallback
        ? `저검색량 안전복구 완료 · 안전 후보 ${allowedCandidates.length}개 · FINAL 상품명 생성 대기`
        : `STEP 4 완료 · 안전 후보 ${allowedCandidates.length}개 · FINAL 상품명 생성 대기`,
      checkpoint_payload: {
        ...state,
        candidates,
        finalCandidates,
        filterResult,
        allowedCandidates,
        lowDemandFallback: lowDemandFallback
          ? {
              source: "identity_option_grounded_v1",
              appliedAt: new Date().toISOString(),
              candidateCount: finalCandidates.length,
            }
          : null,
      },
    });
  }

  const filterResult = requireObject<Step4FilterResult>(
    state.filterResult,
    "STEP 4 필터",
  );
  const allowedCandidates = requireCandidates(
    state.allowedCandidates,
    "STEP 4 허용 후보",
  );

  if (job.stage === "generate_title") {
    const titleResult = await generateKeywordElonTitle({
      source,
      identity,
      candidates: allowedCandidates,
      cutoff: 0,
    });
    return checkpoint(config, job, workerId, {
      stage: "compose_final",
      stage_index: 7,
      progress_percent: 88,
      message: `FINAL 기본 상품명 생성 완료 · 검색어 10개/쇼핑몰 ${EXPECTED_MALL_TITLE_COUNT}개 조립 대기`,
      checkpoint_payload: { ...state, titleResult },
    });
  }

  if (job.stage === "compose_final") {
    const titleResult = requireObject<KeywordElonTitleResult>(
      state.titleResult,
      "FINAL 상품명",
    );
    const result = await composeFinalWithRecovery({
      ...input,
      source,
      collectionMode,
      identity,
      candidates,
      allowedKeys: stringList(filterResult.allowedKeys),
      blockedKeys: blockedKeysFromFilter(filterResult),
      finalMaterialCount:
        Math.max(0, Math.floor(Number(filterResult.allowedCount) || 0)) ||
        allowedCandidates.length,
      titleResult,
    });
    const completedAt = new Date().toISOString();
    return patchClaimedSeoRunJob(config, job.run_id, workerId, {
      status: "ready",
      stage: "completed",
      stage_index: 8,
      progress_percent: 100,
      message: "서버 FINAL 완료 · 컴퓨터가 꺼져도 결과가 보존됩니다.",
      checkpoint_payload: usageCheckpoint(state),
      result_payload: result,
      ...buildSeoRunAutoRegistrationPatch(
        job.input_payload,
        job.registration_status,
        job.registration_payload,
        completedAt,
      ),
      error_message: "",
      lease_owner: null,
      lease_until: null,
      completed_at: completedAt,
    });
  }

  const completedAt = new Date().toISOString();
  return patchClaimedSeoRunJob(config, job.run_id, workerId, {
    status: "ready",
    stage: "completed",
    progress_percent: 100,
    message: "서버 FINAL 완료",
    ...buildSeoRunAutoRegistrationPatch(
      job.input_payload,
      job.registration_status,
      job.registration_payload,
      completedAt,
    ),
    error_message: "",
    lease_owner: null,
    lease_until: null,
    completed_at: job.completed_at ?? completedAt,
  });
}

async function requeueAtBudgetBoundary(
  config: ProductLaunchAdminConfig,
  job: SeoRunJobRow,
  workerId: string,
) {
  return patchClaimedSeoRunJob(config, job.run_id, workerId, {
    status: "queued",
    message: `${job.message || job.stage} · 체크포인트 저장 완료, 다음 서버 실행에서 이어갑니다.`,
    error_message: "",
    not_before: new Date().toISOString(),
    lease_owner: null,
    lease_until: null,
  });
}

async function failOrRetry(
  config: ProductLaunchAdminConfig,
  job: SeoRunJobRow,
  workerId: string,
  error: unknown,
) {
  const message = error instanceof Error ? error.message : String(error);
  const state = record(job.checkpoint_payload);
  const paidStage = Array.isArray(state.keywordUsage) &&
    state.keywordUsage.some(call => record(call).stage === job.stage);
  const canRetry =
    !state.keywordUsagePending && !paidStage &&
    retryableError(error) && job.attempt_count < Math.max(1, job.max_attempts);
  if (canRetry) {
    const retryAt = new Date(
      Date.now() + retryDelayMs(job.attempt_count),
    ).toISOString();
    return patchClaimedSeoRunJob(config, job.run_id, workerId, {
      status: "queued",
      message: `일시 오류 · ${job.stage} 체크포인트에서 자동 재시도 대기`,
      error_message: message.slice(0, 2000),
      not_before: retryAt,
      lease_owner: null,
      lease_until: null,
    });
  }
  return patchClaimedSeoRunJob(config, job.run_id, workerId, {
    status: "failed",
    checkpoint_payload: job.checkpoint_payload,
    message: `서버 실행 중단 · ${job.stage} 체크포인트 보존`,
    error_message: message.slice(0, 2000),
    lease_owner: null,
    lease_until: null,
    completed_at: new Date().toISOString(),
  });
}

async function processClaimedJob(
  config: ProductLaunchAdminConfig,
  initialJob: SeoRunJobRow,
  workerId: string,
  deadline: number,
): Promise<SeoRunProcessResult> {
  let job = initialJob;
  try {
    while (
      job.status === "running" &&
      job.stage !== "completed" &&
      Date.now() + minimumStageStartBudgetMs(job.stage) < deadline
    ) {
      if (job.run_id.startsWith("seo-run-receipt-")) {
        job = await executeStage(config, job, workerId);
        continue;
      }
      const state = record(job.checkpoint_payload);
      job = await withSeoUsage(job.stage, state, async pending => {
        await patchClaimedSeoRunJob(config, job.run_id, workerId, {
          checkpoint_payload: pending, lease_until: nextLease(),
        });
      }, async () => {
        try {
          return await executeStage(config, job, workerId);
        } catch (error) {
          job.checkpoint_payload = usageCheckpoint(state, true);
          throw error;
        }
      });
    }
    if (job.status === "running" && job.stage !== "completed") {
      job = await requeueAtBudgetBoundary(config, job, workerId);
    }
    return {
      runId: job.run_id,
      status: job.status,
      stage: job.stage,
      autoQueuedShoplingRegistration:
        job.status === "ready" &&
        job.registration_status === "queued" &&
        shouldAutoQueueShoplingRegistration(job.input_payload),
    };
  } catch (error) {
    if (isSeoRunLeaseLostError(error)) {
      return {
        runId: job.run_id,
        status: "running",
        stage: job.stage,
        error: "lease transferred",
        autoQueuedShoplingRegistration: false,
      };
    }
    try {
      const failed = await failOrRetry(config, job, workerId, error);
      return {
        runId: failed.run_id,
        status: failed.status,
        stage: failed.stage,
        error: failed.error_message,
        autoQueuedShoplingRegistration: false,
      };
    } catch (persistError) {
      console.error("[seo-run-worker] failed to persist retry state", {
        runId: job.run_id,
        stage: job.stage,
        error:
          persistError instanceof Error
            ? persistError.message
            : String(persistError),
        autoQueuedShoplingRegistration: false,
      });
      return {
        runId: job.run_id,
        status: "running",
        stage: job.stage,
        error:
          persistError instanceof Error
            ? persistError.message
            : String(persistError),
        autoQueuedShoplingRegistration: false,
      };
    }
  }
}

export async function processSeoRunQueue(options: {
  workerId?: string;
  maxJobs?: number;
  timeBudgetMs?: number;
} = {}) {
  const configResult = getProductLaunchAdminConfig();
  if (!configResult.ok) {
    throw new Error(configResult.body.message);
  }
  const config = configResult.value;
  const workerId =
    text(options.workerId) ||
    `seo-run:${process.env.VERCEL_REGION || "local"}:${crypto.randomUUID()}`;
  const maxJobs = Math.max(
    1,
    Math.min(6, Math.trunc(options.maxJobs ?? SEO_RUN_MAX_JOBS_PER_TICK)),
  );
  const timeBudgetMs = Math.max(
    20_000,
    Math.min(280_000, Math.trunc(options.timeBudgetMs ?? SEO_RUN_DEFAULT_TIME_BUDGET_MS)),
  );
  const deadline = Date.now() + timeBudgetMs;
  const claimed: SeoRunJobRow[] = [];
  for (let index = 0; index < maxJobs; index += 1) {
    const job = await claimNextSeoRunJob(
      config,
      `${workerId}:${index + 1}`,
      SEO_RUN_LEASE_SECONDS,
    );
    if (!job) break;
    claimed.push(job);
  }
  const settled = await Promise.allSettled(
    claimed.map((job, index) =>
      processClaimedJob(config, job, `${workerId}:${index + 1}`, deadline),
    ),
  );
  const results: SeoRunProcessResult[] = settled.map((entry, index) => {
    if (entry.status === "fulfilled") return entry.value;
    const job = claimed[index];
    const message =
      entry.reason instanceof Error ? entry.reason.message : String(entry.reason);
    console.error("[seo-run-worker] isolated job rejection", {
      runId: job.run_id,
      stage: job.stage,
      error: message,
      autoQueuedShoplingRegistration: false,
    });
    return {
      runId: job.run_id,
      status: "running",
      stage: job.stage,
      error: message,
      autoQueuedShoplingRegistration: false,
    };
  });
  return {
    workerId,
    claimedCount: claimed.length,
    completedCount: results.filter((row) => row.status === "ready").length,
    failedCount: results.filter((row) => row.status === "failed").length,
    queuedCount: results.filter((row) => row.status === "queued").length,
    autoQueuedRegistrationCount: results.filter(
      (row) => row.autoQueuedShoplingRegistration,
    ).length,
    results,
  };
}
