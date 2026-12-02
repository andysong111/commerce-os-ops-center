"use client";
import type { ReceiptOnSaleRow } from "./receiptOnSaleCore";
import { acquireShoplingTurn, type ShoplingTurn } from "./shoplingCardTurn";
import { waitForShoplingStockIdle } from "./shoplingStockReadyBarrier";
import { requireShoplingAuthenticatedSession } from "./shoplingStockSessionPreflight";
import { supportsStockPopupRecovery, supportsStockParentFinalization } from "./shoplingStockLaunchPlan";

const endpoint = "/api/china-order-manager/receipt-on-sale";
const bridge = "COMMERCE_OS_SHOPLING_STOCK_SYNC_";
type Job = { jobId: string; barcode: string; desiredStatus: "ON_SALE"; stockBatchPlan: string };
type Reply = { ok: boolean; rows: ReceiptOnSaleRow[]; outcome?: string; workerArchived?: boolean; job?: Job; message?: string };
async function request(url: string, init: RequestInit = {}, retry = true, retrying?: () => void): Promise<Reply> {
  for (let i = 0; ; i++) {
    const response = await fetch(url, { ...init, cache: "no-store", credentials: "same-origin" }).catch(() => null);
    const data: Reply | null = response ? await response.json().catch(() => null) : null;
    if (response?.ok && data?.ok) return data;
    const transient = !response || [408, 429, 502, 503, 504].includes(response.status) ||
      (!data && (response.ok || response.status >= 500));
    if (!transient) throw new Error(data?.message || `입고 전송 기록을 확인하지 못했습니다 (HTTP ${response?.status}).`);
    if (!retry || i >= 2) throw new Error("업무센터의 응답이 지연됐습니다. 저장된 접수 기록에서 이어갈 수 있습니다.");
    retrying?.();
    await new Promise(resolve => setTimeout(resolve, 1000 * (i + 1)));
  }
}
function post(draftId: string, action: string, fields = {}, retrying?: () => void) {
  return request(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...fields, draftId, action }) },
    ["claim", "finish", "refresh"].includes(action), retrying);
}
export async function readInboundOnSale(draftId: string) {
  return (await request(endpoint + "?draftId=" + encodeURIComponent(draftId))).rows;
}
export async function reviewInboundOnSale(draftId: string, rows: ReceiptOnSaleRow[], signal?: AbortSignal) {
  for (const row of rows.filter(item => item.canRecheck)) {
    if (signal?.aborted) return;
    await post(draftId, "review", { jobId: row.jobId });
  }
}
function resultFrom(event: MessageEvent) {
  const d = event.data;
  if (event.source !== window || event.origin !== location.origin || d?.type !== bridge + "RESULT" ||
    d.__commerceOsStockSyncBridgeHF27 !== true || !supportsStockParentFinalization(d.extensionVersion) ||
    !["SUCCEEDED", "FAILED", "UNCERTAIN"].includes(d.outcome) || d.job?.jobId !== d.jobId ||
    d.job?.desiredStatus !== "ON_SALE" || !d.job?.stockBatchPlan || typeof d.jobId !== "string" || !d.jobId.startsWith("receipt-onsale:")) return null;
  return { jobId: d.jobId, barcode: String(d.job.barcode), outcome: String(d.outcome), evidence: d.evidence, message: String(d.message || ""), finishedAt: Number(d.finishedAt) };
}

export function watchReceiptOnSaleRecovery(draftId: string, rows: ReceiptOnSaleRow[], changed: () => void, failed: (message: string) => void) {
  const eligible = new Map(rows.filter(r => r.state === "STARTED" || (r.state === "HELD" && !r.canRecheck)).map(r => [r.jobId, r]));
  const saving = new Set<string>();
  const listen = (event: MessageEvent) => {
    const r = resultFrom(event);
    const row = r && eligible.get(r.jobId);
    if (!r || !row || row.barcode !== r.barcode) return;
    const evidence = r.evidence;
    const latePartial = r.outcome === "UNCERTAIN" && evidence?.code === "SHOPLING_HF102_PARTIAL_OR_UNCERTAIN" &&
      ["HF86_TRUSTED_CLICK_POPUP_TIMEOUT", "A21_POPUP_NOT_OPENED_HF53"].includes(evidence.failureCode);
    if (row.state !== "STARTED" && r.outcome !== "SUCCEEDED" && !latePartial) return;
    const key = r.jobId + ":" + r.outcome;
    if (saving.has(key)) return;
    saving.add(key);
    void post(draftId, "finish", r).then(saved => { if (row.state === "STARTED" || saved.outcome === "SUCCEEDED") changed(); }).catch(error => { saving.delete(key); failed(error.message); });
  };
  if (eligible.size) {
    window.addEventListener("message", listen);
    window.postMessage({ type: bridge + "EXTENSION_PING" }, location.origin);
  }
  return () => window.removeEventListener("message", listen);
}

async function dispatch(job: Job, draftId: string, turn: ShoplingTurn) {
  turn.observeStock(job);
  const started = Date.now();
  const result = await new Promise<NonNullable<ReturnType<typeof resultFrom>>>((resolve) => {
    // Read only the persisted terminal receipt. A resume must never issue another START.
    const readOriginal = () => window.postMessage({ type: "COMMERCE_OS_READ_INBOUND_RECEIPT",
      draftId, jobId: job.jobId, barcode: job.barcode }, location.origin);
    const done = (value: NonNullable<ReturnType<typeof resultFrom>>) => {
      clearTimeout(timer); clearInterval(replay);
      window.removeEventListener("pageshow", readOriginal);
      window.removeEventListener("online", readOriginal);
      window.removeEventListener("message", listen); resolve(value);
    };
    const listen = (event: MessageEvent) => {
      if (event.source === window && event.origin === location.origin && event.data?.type === "COMMERCE_OS_INBOUND_RECEIPT_SAVED" &&
          event.data.draftId === draftId && event.data.jobId === job.jobId && event.data.barcode === job.barcode) readOriginal();
      const r = resultFrom(event);
      if (r && r.jobId === job.jobId && r.barcode === job.barcode && r.finishedAt >= started) done(r);
    };
    const replay = window.setInterval(readOriginal, 12000);
    window.addEventListener("pageshow", readOriginal);
    window.addEventListener("online", readOriginal);
    const timer = window.setTimeout(() => done({ jobId: job.jobId, barcode: job.barcode, outcome: "UNCERTAIN", finishedAt: Date.now(),
      message: "접수 응답 대기시간 경과 · 원래 전송 결과 확인 필요", evidence: {} }), 31 * 60 * 1000);
    window.addEventListener("message", listen);
    window.postMessage({ type: bridge + "START", job }, location.origin);
  });
  const saved = await post(draftId, "finish", result);
  return { outcome: saved.outcome, workerArchived: saved.workerArchived, message: saved.message || result.message };
}

async function requireReceiptBridge(newDispatch = false) {
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); window.removeEventListener("message", listen); };
    const listen = (event: MessageEvent) => {
      const d = event.data;
      if (event.source !== window || event.origin !== location.origin || d?.type !== bridge + "EXTENSION_READY" || d.__commerceOsStockSyncBridgeHF27 !== true) return;
      cleanup();
      if ((newDispatch ? supportsStockPopupRecovery : supportsStockParentFinalization)(d.extensionVersion)) resolve();
      else reject(new Error(newDispatch ? "아래 판매중 전송 확장을 v0.6.65 이상으로 업데이트해 주세요." : "Shopling 재고상태 확장 v0.6.62 이상이 필요합니다."));
    };
    const timer = window.setTimeout(() => { cleanup(); reject(new Error("Shopling 재고상태 확장 연결을 확인하세요.")); }, 3500);
    window.addEventListener("message", listen);
    window.postMessage({ type: bridge + "EXTENSION_PING" }, location.origin);
  });
}

export async function holdDetachedReceipt(draftId: string, row: ReceiptOnSaleRow) {
  if (!row.canHold) throw new Error("진행 중인 전송의 결과를 기다려 주세요.");
  await requireReceiptBridge();
  await waitForShoplingStockIdle();
  await post(draftId, "hold", { jobId: row.jobId, barcode: row.barcode });
}

export async function runInboundReceiptOnSaleSync(draftId: string, progress?: (message: string) => void, selectedCodes?: string[], signal?: AbortSignal,
  onRows?: (rows: ReceiptOnSaleRow[]) => void) {
  progress?.("이번 차시의 전송 대기 목록을 확인하고 있습니다.");
  let rows = (await post(draftId, "refresh")).rows;
  function publish(item: ReceiptOnSaleRow, patch: Partial<ReceiptOnSaleRow>) {
    rows = rows.map(row => row.jobId === item.jobId ? { ...row, ...patch } : row);
    if (!signal?.aborted) onRows?.(rows);
  }
  if (signal?.aborted) return { rows, message: "" };
  onRows?.(rows);
  const selected = selectedCodes && new Set(selectedCodes);
  const todo = rows.filter(r => r.canStart && (!selected || selected.has(r.barcode)));
  if (rows.some(row => row.state === "STARTED")) {
    return { rows, message: "이미 시작한 판매중 전송의 접수 결과를 기다리고 있습니다." };
  }
  if (todo.length) {
    progress?.("Shopling 확장 연결과 로그인 상태를 확인하고 있습니다.");
    await requireReceiptBridge(true);
  }
  let previousFailure = "";
  let workerWasNotReady = false;
  let stopReason = "";
  for (const [index, item] of todo.entries()) {
    if (signal?.aborted) break;
    const turn = await acquireShoplingTurn("receipt", item.jobId, item.barcode + " 입고 판매중", progress ?? (() => {}), () => !signal?.aborted);
    try {
      if (previousFailure) progress?.(`${previousFailure} 보류 · 다음 상품을 위한 샵플링 작업창을 확인하고 있습니다.`);
      await waitForShoplingStockIdle();
      if (previousFailure || index === 0) {
        await requireShoplingAuthenticatedSession();
        previousFailure = "";
      }
      if (signal?.aborted) break;
      progress?.(`판매중 전송 계획 확인 ${index + 1}/${todo.length} · ${item.barcode}`);
      await turn.begin();
      if (signal?.aborted) break;
      // Only the pending plan request can be retried. The extension START below is issued once.
      const claim = await post(draftId, "claim", { jobId: item.jobId, attemptId: crypto.randomUUID() },
        () => progress?.(`${item.barcode} · 서버 응답 지연으로 같은 판매중 전송 계획을 다시 확인하고 있습니다.`));
      if (!claim.job) {
        publish(item, { state: "HELD", canStart: false, canRecheck: true, message: claim.message || "상품 연결 확인 필요" });
        continue;
      }
      if (claim.job.jobId !== item.jobId || claim.job.barcode !== item.barcode || !claim.job.stockBatchPlan || claim.job.desiredStatus !== "ON_SALE") throw new Error("전송 계획과 입고 B코드가 일치하지 않습니다.");
      publish(item, { state: "STARTED", canStart: false, message: "샵플링 원본 전송 접수 대기" });
      progress?.(`판매중 전송 ${index + 1}/${todo.length} · ${item.barcode} · 샵플링 접수 대기`);
      const finished = await dispatch(claim.job, draftId, turn);
      if (finished.outcome === "SUCCEEDED") {
        workerWasNotReady = false;
        publish(item, { state: "ACCEPTED", message: finished.message || "Shopling 전송 접수 확인" });
      } else if (finished.outcome === "FAILED" || (finished.outcome === "UNCERTAIN" && finished.workerArchived)) {
        // If the old popup is still active the next turn waits for read-only reconciliation.
        if (finished.workerArchived) await turn.parkReceipt();
        // The server has recorded this terminal failure. It blocks overlapping goods
        // keys on the next claim. Never put this job back into this run's queue.
        publish(item, { state: "HELD", message: finished.message || "판매중 전송 실패" });
        previousFailure = item.barcode;
        const workerNotReady = finished.message === "HF76_FRESH_A21_WORKER_NOT_READY";
        if (workerWasNotReady && workerNotReady) {
          stopReason = "다시 확인한 샵플링 전송창도 준비되지 않아 남은 상품은 대기로 두었습니다.";
          break;
        }
        workerWasNotReady = workerNotReady;
      } else {
        stopReason = `${item.barcode}의 원래 송신 결과를 확인해야 합니다. 이후 전송을 멈췄습니다.`;
        break;
      }
    } finally { await turn.close(); }
  }
  const status = await readInboundOnSale(draftId);
  const counts = `접수 ${status.filter(r => r.state === "ACCEPTED").length}건 · 보류 ${status.filter(r => r.state === "HELD").length}건 · 진행 중 ${status.filter(r => r.state === "STARTED").length}건 · 대기 ${status.filter(r => r.state === "PENDING").length}건`;
  return { rows: status, message: `${stopReason || "이번 차시 판매중 전송"} · ${counts}` };
}
