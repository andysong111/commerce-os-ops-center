import { createHash } from "node:crypto";
import { acceptSaurusHostedReceipt, object } from "./aiSaurusBulkDetailCore";
import { readSaurusReviewAssets, saurusResultImageUrl } from "./aiSaurusReviewAssets";
import { AI_SAURUS_MAX_ATTEMPTS, SAURUS_UNBILLED_EXPIRY, isSaurusUnbilledExpiry, type AiSaurusBatchProduct, type AiSaurusDetailBatch } from "./aiSaurusBulkDetailTypes";
import {
  canonicalOpsOffer, OPS_SAURUS_CONTRACT, OPS_SAURUS_PRODUCTION, OPS_SAURUS_STATUS_PATH,
  opsCorrectionKey, opsDetailSecret, signOpsDispatch, type OpsDetailDispatch,
} from "./opsDetailDispatch";

const SHA = /^[a-f0-9]{64}$/;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const BROWSER_WINDOW_MS = 90 * 60_000;

async function productionJson(path: string, init: RequestInit = {}) {
  const response = await fetch(OPS_SAURUS_PRODUCTION + path, {
    ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(18_000),
  }).catch(() => { throw Error("OPS-NETWORK"); });
  if (!response.ok) throw Error([401,403].includes(response.status) ? "OPS-PROVIDER-AUTH" : "OPS-NETWORK");
  return object(await response.json().catch(() => { throw Error("OPS-REPLY"); }));
}

export async function readOpsSaurusRelease() {
  const [contract, manifest] = await Promise.all([
    productionJson(OPS_SAURUS_STATUS_PATH), productionJson("/extension/manifest.json"),
  ]);
  if (contract.contract !== OPS_SAURUS_CONTRACT || contract.enabled !== true ||
      typeof contract.deployment !== "string" || !/^[a-f0-9]{40}$/.test(contract.deployment) ||
      typeof contract.engine !== "string" || !contract.engine ||
      typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
      contract.importer !== manifest.version || !Number.isSafeInteger(contract.credits) || Number(contract.credits) <= 0)
    throw new Error("OPS-RELEASE · 운영 엔진과 확장 버전을 확인해 주세요.");
  return {
    deployment: contract.deployment, engine: contract.engine, importer: manifest.version, maxCredits: Number(contract.credits),
    ...(contract.sourceReview === true ? { sourceReview: true as const } : {}),
    ...(contract.inlineReview === true ? { inlineReview: true as const } : {}),
    ...(contract.backgroundReview === true ? { backgroundReview: true as const } : {}),
  };
}

export function dispatchClaims(product: AiSaurusBatchProduct, expires: number): OpsDetailDispatch {
  if (!product.dispatch) throw new Error("AI 사우루스 요청을 찾지 못했습니다.");
  const source = canonicalOpsOffer(product.sourceUrl);
  if (!source) throw new Error("제작용 1688 링크를 확인해 주세요.");
  return {
    attempt: product.dispatch.attempt, inputHash: product.inputHash, source,
    name: product.name, options: product.options, email: product.dispatch.email,
    ...(product.reviewOptions === undefined ? {} : { reviewOptions: product.reviewOptions }),
    importer: product.dispatch.importer, deployment: product.dispatch.deployment, maxCredits: product.dispatch.maxCredits, expires,
  };
}

export function browserLaunchUrl(product: AiSaurusBatchProduct, now = Date.now()) {
  if (!product.dispatch || product.dispatch.providerJobId) throw new Error("이미 제작을 시작한 상품입니다.");
  const expires = Date.parse(product.dispatch.startedAt) + BROWSER_WINDOW_MS;
  if (expires <= now) throw new Error("제작 창이 만료되었습니다. 작업 상태를 먼저 새로고침해 주세요.");
  const launch = new URL("/kr/app", OPS_SAURUS_PRODUCTION);
  const claims = dispatchClaims(product, expires);
  launch.searchParams.set("source_link", claims.source);
  launch.searchParams.set("ops", claims.attempt);
  launch.hash = new URLSearchParams({ ops_detail: signOpsDispatch(claims, opsDetailSecret()) }).toString();
  return launch.toString();
}

export async function readOpsSaurusStatus(product: AiSaurusBatchProduct, now = Date.now()) {
  const payload = dispatchClaims(product, now + 5 * 60_000);
  return productionJson(OPS_SAURUS_STATUS_PATH, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "status", dispatch: signOpsDispatch(payload, opsDetailSecret()) }),
  });
}

export async function opsQualityAction(product: AiSaurusBatchProduct, action: "gallery" | "correct" | "resume_analysis" | "use_images", version = "", roles: string[] = []) {
  const jobId = product.dispatch?.providerJobId;
  if (!jobId || product.stage !== "running") throw Error("검수 중인 제작 작업을 찾지 못했습니다.");
  const secret = opsDetailSecret();
  const key = action === "gallery" ? secret : opsCorrectionKey(secret, jobId, action + ":" + version, roles);
  return productionJson(OPS_SAURUS_STATUS_PATH, {
    method: "POST", headers: {"Content-Type":"application/json"},
    body: JSON.stringify({action, jobId, version, roles, dispatch:signOpsDispatch(dispatchClaims(product, Date.now()+60_000), key)}),
  });
}

export function startOpsSaurusProduct(
  batch: AiSaurusDetailBatch, id: string, email: string, now: string,
  release: Awaited<ReturnType<typeof readOpsSaurusRelease>>, collectQueued = false,
) {
  const product = batch.products.find((row) => row.id === id);
  const replaces = product?.replacesExpiredAttempt;
  const reuseSlot = Boolean(replaces && product?.dispatch?.attempt === replaces && !product.dispatch.providerJobId &&
    !product.receipt && !product.run && product.attempts > 0);
  if (!product || product.stage !== "waiting_connection" || (replaces && !reuseSlot) ||
      product.attempts + (reuseSlot ? 0 : 1) > AI_SAURUS_MAX_ATTEMPTS ||
      (batch.products.some((row) => row.stage === "running") &&
       !(collectQueued && release.backgroundReview && batch.queuedIds?.[0] === id))) {
    throw new Error("현재 제작 중인 상품을 마치고 준비된 상품을 선택해 주세요.");
  }
  if (product.reviewOptions !== undefined && !release.sourceReview) {
    throw new Error("AI 사우루스의 1688 수집 후 검토 기능을 확인하지 못했습니다.");
  }
  const attempts = product.attempts + (reuseSlot ? 0 : 1);
  const identity = [OPS_SAURUS_CONTRACT, batch.id, product.id, product.inputHash, attempts];
  if (replaces) identity.push(replaces);
  const attempt = createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("hex");
  const next: AiSaurusBatchProduct = {
    ...product, stage: "running", attempts, replacesExpiredAttempt: undefined, error: undefined,
    dispatch: { attempt, email, importer: release.importer, deployment: release.deployment, maxCredits: release.maxCredits, startedAt: now },
    run: undefined, receipt: undefined,
  };
  return { batch: replaceProduct(batch, next, now), product: next };
}

export function replaceProduct(batch: AiSaurusDetailBatch, product: AiSaurusBatchProduct, now: string) {
  return { ...batch, revision: batch.revision + 1, updatedAt: now,
    products: batch.products.map((row) => row.id === product.id ? product : row) };
}

// The provider reports only {state:"collecting"} if its ledger contains no job.
function contradictsNoJob(state: Record<string, unknown>) {
  return state.providerJobId !== undefined || state.creditCost !== undefined || state.costReceiptId !== undefined ||
    state.assetId !== undefined || state.hostedUrl !== undefined;
}

function expiredWithoutJob(product: AiSaurusBatchProduct, state: Record<string, unknown>, now: number) {
  return state.state === "collecting" && !contradictsNoJob(state) &&
    product.dispatch && !product.dispatch.providerJobId && !product.receipt && !product.run &&
    Date.parse(product.dispatch.startedAt) + BROWSER_WINDOW_MS + 60_000 <= now;
}

export function verifySaurusFailedRetry(product: AiSaurusBatchProduct, state: Record<string, unknown>, now: number) {
  if (isSaurusUnbilledExpiry(product)) {
    if (expiredWithoutJob(product, state, now)) return product.dispatch!.attempt;
    throw new Error("크레딧 미사용 만료를 확인하지 못했습니다. 이전 제작 상태를 확인해 주세요.");
  }
  if (state.state !== "failed" && (state.state !== "collecting" || contradictsNoJob(state) || product.dispatch?.providerJobId)) {
    throw new Error("이전 제작의 최종 상태가 아직 확인되지 않았습니다.");
  }
}

export function reconcileOpsSaurusStatus(product: AiSaurusBatchProduct, state: Record<string, unknown>, now: number): AiSaurusBatchProduct {
  if (!product.dispatch || product.stage !== "running") return product;
  const dispatch = product.dispatch;
  if (state.state === "collecting") {
    if (contradictsNoJob(state) || dispatch.providerJobId || product.run || product.receipt) throw Error("OPS-RECEIPT");
    if (expiredWithoutJob(product, state, now)) {
      return { ...product, stage: "failed", error: SAURUS_UNBILLED_EXPIRY };
    }
    return product;
  }
  if (typeof state.providerJobId !== "string" || !ID.test(state.providerJobId) ||
      (dispatch.providerJobId && dispatch.providerJobId !== state.providerJobId) ||
      typeof state.engine !== "string" || !state.engine) throw new Error("AI 사우루스 작업 식별 정보가 일치하지 않습니다.");
  const next = { ...product, dispatch: { ...dispatch, providerJobId: state.providerJobId } };
  if (state.state === "running") {
    const progress = Math.min(99, Math.max(0, Number(state.progress) || 0));
    const value = state.attention;
    const attention = value === "quality" || value === "analysis" || value === "provider" || value === "input" ? value : undefined;
    return dispatch.progress === progress && dispatch.providerJobId && dispatch.attention === attention
      ? product : { ...next, dispatch: { ...next.dispatch, progress, attention } };
  }
  if (!Number.isSafeInteger(state.creditCost) || Number(state.creditCost) < 0 ||
      Number(state.creditCost) > dispatch.maxCredits || typeof state.costReceiptId !== "string" || !state.costReceiptId)
    throw new Error("AI 사우루스 비용을 확인하지 못했습니다.");
  if (state.state === "failed") return { ...next, stage: "failed", error: String(state.message ?? "AI 사우루스 제작에 실패했습니다.") };
  const { hostedUrl, qa, assetId, sha256 } = state;
  if (state.state !== "succeeded" || (qa !== "passed" && qa !== "operator_confirmed") || typeof assetId !== "string" || !ID.test(assetId) ||
      hostedUrl !== saurusResultImageUrl(assetId) ||
      typeof sha256 !== "string" || !SHA.test(sha256)) throw new Error("AI 사우루스 최종 호스팅 결과를 확인하지 못했습니다.");
  const credits = Number(state.creditCost);
  const reviewAssets = readSaurusReviewAssets(state.reviewAssets, assetId);
  return acceptSaurusHostedReceipt({
    ...next,
    run: {
      attemptKey: dispatch.attempt, inputHash: product.inputHash, sessionEvidenceId: state.providerJobId,
      release: { origin: OPS_SAURUS_PRODUCTION, deploymentId: dispatch.deployment, engineVersion: state.engine,
        importerVersion: dispatch.importer, contractVersion: OPS_SAURUS_CONTRACT, hostingOrigins: [OPS_SAURUS_PRODUCTION] },
      approvedBudgetMinor: dispatch.maxCredits, currency: "CRD",
    },
  }, {
    attemptKey: dispatch.attempt, inputHash: product.inputHash, itemId: product.id, deploymentId: dispatch.deployment,
    sessionEvidenceId: state.providerJobId, providerJobId: state.providerJobId, hostedImageUrl: hostedUrl,
    sha256, qa, transferReceiptId: assetId, costReceiptId: state.costReceiptId, costMinor: credits, currency: "CRD",
    ...(reviewAssets ? { reviewAssets } : {}),
  });
}
