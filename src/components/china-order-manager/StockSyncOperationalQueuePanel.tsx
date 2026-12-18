"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { INVENTORY_QUEUE_PATH, inventoryStockReadClient, startInventoryPolling } from "@/lib/inventoryStockConnection";
import { planShoplingStockLaunch, supportsAllDateStockSync, supportsStockMultiSearch, supportsMallPriceDropdown } from "@/lib/shoplingStockLaunchPlan";
import { requireShoplingAuthenticatedSession } from "@/lib/shoplingStockSessionPreflight";
import { acquireShoplingTurn } from "@/lib/shoplingCardTurn";
import { waitForShoplingStockIdle } from "@/lib/shoplingStockReadyBarrier";
import { selectExactShoplingStockQueueJob, type ShoplingStockQueueSelection } from "@/lib/shoplingStockQueueSelection";

type ProductKind = "OPTION" | "SINGLE";
type DesiredStatus = "SOLD_OUT" | "ON_SALE";
type SyncOutcome = "STARTED" | "SUCCEEDED" | "FAILED" | "UNCERTAIN";
import { missingStockPlanReceipts, orderStockBatchJobs, preflightShoplingStockJobs, retainQueueCommandPlans, verifyStockPlanTerminal, type StockBatchPlanFields } from "@/lib/shoplingStockBatchPreflight";

type SyncJob = StockBatchPlanFields & {
  confirmedStockDependencies?: string[];
  jobId: string; barcode: string; productName: string; productKind: ProductKind;
  modelNo: string | null; goodsKeys: string[]; desiredStatus: DesiredStatus;
  desiredSince: string; exactInventoryQuantity: number; resetAt: string; route: string[];
  inventoryQuantityKnown?: boolean; manualStatusOnly?: boolean;
  directOperatorCommand?: boolean;
  retransmissionRequestId?: string;
  operationalQueue?: true; parallelBatchId?: string; parallelLane?: number; ignoreWindowClose?: true;
};
type StockRow = {
  barcode: string; productName: string; productKind: ProductKind; exactInventoryQuantity: number;
  desiredStatus: DesiredStatus; desiredSince: string; latestSyncOutcome: SyncOutcome | null;
  latestSyncAt: string | null; syncNeeded: boolean; syncBlocked: boolean; syncBlockReason: string | null;
  inventoryQuantityKnown?: boolean; manualStatusOnly?: boolean;
};
type StockReport = { state: "READY" | "BLOCKED"; pendingSyncCount: number; uncertainSyncCount: number; rows: StockRow[] };
export type QueuePayload = { ok?: boolean; jobs?: SyncJob[]; report: StockReport; message?: string };
type ResultMessage = {
  type: "COMMERCE_OS_SHOPLING_STOCK_SYNC_RESULT"; jobId: string; job?: SyncJob | null;
  outcome: Exclude<SyncOutcome, "STARTED">; message?: string; evidence?: unknown; finishedAt?: number;
};
type ActiveBatch = {
  mode: "PARALLEL" | "SINGLE";
  batchId: string;
  jobs: SyncJob[];
  startedJobIds: Set<string>;
  startRecordPromises: Map<string, Promise<void>>;
  terminalJobIds: Set<string>;
  dispatchedAt: number;
};
type LocalException = { jobId: string; barcode: string; outcome: Exclude<SyncOutcome, "STARTED">; message: string };
type TerminalSummary = {
  barcode: string;
  outcome: Exclude<SyncOutcome, "STARTED">;
  message: string;
  finishedAt: number;
  preSearchBlocked: boolean;
};
const PARALLEL_START = "COMMERCE_OS_SHOPLING_STOCK_SYNC_PARALLEL_START";
const PARALLEL_STATUS = "COMMERCE_OS_SHOPLING_STOCK_SYNC_PARALLEL_STATUS";
const SINGLE_START = "COMMERCE_OS_SHOPLING_STOCK_SYNC_START";
const KNOWN_TERMINAL_RECOVERY_ACTION = "RECOVER_KNOWN_SHOPLING_TERMINAL";
function isKnownTerminalRecoveryJob(job: SyncJob) {
  const knownIdentity =
    (job.barcode === "BBB4-3" && job.productKind === "SINGLE") ||
    (job.barcode === "BBD3-1" && job.productKind === "OPTION");
  return Boolean(
    knownIdentity &&
      job.desiredStatus === "SOLD_OUT" &&
      job.exactInventoryQuantity === 0 &&
      job.inventoryQuantityKnown !== false &&
      job.manualStatusOnly !== true,
  );
}
function statusLabel(value: DesiredStatus) { return value === "SOLD_OUT" ? "품절" : "판매중"; }
function kindLabel(value: ProductKind) { return value === "OPTION" ? "옵션" : "단품"; }
function randomId(prefix: string) {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}:${random}`;
}
function stableEventId(prefix: string, job: SyncJob, outcome: SyncOutcome, finishedAt?: number) {
  return [prefix, job.jobId, outcome, Number(finishedAt || 0)].filter(Boolean).join(":").slice(0, 480);
}
function prioritySort(left: SyncJob, right: SyncJob) {
  const difference = (left.desiredStatus === "SOLD_OUT" ? 0 : 1) - (right.desiredStatus === "SOLD_OUT" ? 0 : 1);
  if (difference !== 0) return difference;
  const time = Date.parse(left.desiredSince) - Date.parse(right.desiredSince);
  if (Number.isFinite(time) && time !== 0) return time;
  return left.barcode.localeCompare(right.barcode);
}
function operationalJob(job: SyncJob, batchId: string, lane: number): SyncJob {
  return { ...job, operationalQueue: true, parallelBatchId: batchId, parallelLane: lane, ignoreWindowClose: true };
}
function phaseLabel(phase: string) {
  if (phase === "IDLE") return "대기 중";
  if (phase === "SINGLE_DONE" || phase === "DONE") return "작업 종료 · 성공";
  if (phase === "SINGLE_EXCEPTION") return "작업 종료 · 실패/확인 필요";
  if (phase === "PAUSED") return "자동처리 중지";
  if (phase.includes("FAILED") || phase.includes("EXCEPTION")) return "작업 종료 · 오류";
  if (phase.includes("START") || phase.includes("RUNNING")) return "처리 중";
  return phase;
}
function isPreSearchDateFailure(message: string, evidence: unknown) {
  const raw = `${message} ${JSON.stringify(evidence ?? {})}`;
  return raw.includes("SEARCH_DATE_FIELDS_AMBIGUOUS") ||
    raw.includes("검색 시작일·종료일을 정확히 특정하지 못해") ||
    raw.includes("PRE_SEARCH_DATE_BINDING");
}

export function StockSyncOperationalQueuePanel({ initialPayload }: { initialPayload?: QueuePayload | null } = {}) {
  // The parent already awaited a validated explicit Q response. Paint it during
  // the first render, not through a visibility-gated passive effect or timed cache.
  // It is display state only: launchNext still performs a fresh authoritative read.
  const [jobs, setJobs] = useState<SyncJob[]>(() =>
    initialPayload?.ok === true && initialPayload.report?.state === "READY" && Array.isArray(initialPayload.jobs)
      ? [...initialPayload.jobs].sort(prioritySort)
      : [],
  );
  const [report, setReport] = useState<StockReport | null>(() =>
    initialPayload?.ok === true && initialPayload.report?.state === "READY" && Array.isArray(initialPayload.report.rows)
      ? initialPayload.report
      : null,
  );
  const [extensionReady, setExtensionReady] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState("");
  const [draining, setDraining] = useState(false);
  const [phase, setPhase] = useState("IDLE");
  const [notice, setNotice] = useState("");
  const [runningBarcodes, setRunningBarcodes] = useState<string[]>([]);
  const [localExceptions, setLocalExceptions] = useState<LocalException[]>([]);
  const [terminalSummary, setTerminalSummary] = useState<TerminalSummary | null>(null);
  const [recoveringKnownTerminalJobId, setRecoveringKnownTerminalJobId] = useState("");
  const panelRef = useRef<HTMLElement | null>(null);
  const connectionFailed = useRef(false);
  const jobsById = useRef(
    new Map<string, SyncJob>(
      initialPayload?.ok === true && Array.isArray(initialPayload.jobs)
        ? initialPayload.jobs.map((job) => [job.jobId, job])
        : [],
    ),
  );
  const handledResults = useRef(new Set<string>());
  const activeBatch = useRef<ActiveBatch | null>(null);
  const excludedThisRun = useRef(new Set<string>());
  const frozenJobs = useRef<SyncJob[] | null>(null);
  const savedPlanIds = useRef(new Set<string>());
  const acceptedPlanBarcodes = useRef(new Set<string>());
  const continueAfterBatch = useRef(false);
  const extensionVersionRef = useRef("");
  const requestedSingleRun = useRef<ShoplingStockQueueSelection | null>(null);
  const runGeneration = useRef(0);

  // Execution defaults to a fresh read. Only passive polls may share an in-flight
  // overview read, and no completed job list is ever used as a transport cache.
  const loadQueue = useCallback(async (fresh = true) => {
    try {
      const payload = await inventoryStockReadClient.read<QueuePayload>(INVENTORY_QUEUE_PATH, fresh);
      const nextJobs = Array.isArray(payload.jobs) ? [...payload.jobs].sort(prioritySort) : [];
      setJobs(nextJobs);
      setReport(payload.report);
      nextJobs.forEach((job) => jobsById.current.set(job.jobId, job));
      if (connectionFailed.current) setNotice("재고 조회 연결이 복구되었습니다. 실제 송신은 기존 승인 절차를 유지합니다.");
      connectionFailed.current = false;
      return { jobs: nextJobs, report: payload.report };
    } catch (error) {
      connectionFailed.current = true;
      setJobs([]);
      setReport(null);
      setNotice(error instanceof Error ? error.message : "운영 재고상태 큐 조회 실패");
      throw error;
    }
  }, []);

  const recordSync = useCallback(async (job: SyncJob, outcome: SyncOutcome, message: string, evidence?: unknown, finishedAt?: number) => {
    // Never route writes through the read retry/coalescing helper.
    const response = await fetch("/api/inventory-stock-control/sync", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        eventId: outcome === "STARTED" ? stableEventId("shopling-stock-started", job, outcome) : stableEventId("shopling-stock-result", job, outcome, finishedAt || Date.now()),
        jobId: job.jobId, barcode: job.barcode, productKind: job.productKind, modelNo: job.modelNo,
        desiredStatus: job.desiredStatus, outcome, message,
        evidence: { operationalQueue: true, maxConcurrentLanes: 1, windowCloseIgnored: true,
          inventoryQuantityKnown: job.inventoryQuantityKnown !== false,
          manualStatusOnly: job.manualStatusOnly === true,
          directOperatorCommand: job.directOperatorCommand === true,
          ...(evidence && typeof evidence === "object" && !Array.isArray(evidence) ? evidence as Record<string, unknown> : { extensionEvidence: evidence ?? null }) },
      }),
    });
    const payload = await response.json().catch(() => ({})) as { ok?: boolean; message?: string };
    if (!response.ok || !payload.ok) throw new Error(payload.message || "운영 큐 Shopling 결과를 원장에 저장하지 못했습니다.");
  }, []);
  const blockedRows = useMemo(() => {
    const directCommandBarcodes = new Set(
      jobs
        .filter((job) => job.directOperatorCommand === true)
        .map((job) => job.barcode),
    );
    return (report?.rows ?? []).filter(
        (row) =>
          row.syncNeeded &&
          row.syncBlocked &&
          !directCommandBarcodes.has(row.barcode) &&
          !runningBarcodes.includes(row.barcode),
      );
  }, [jobs, report, runningBarcodes]);

  const launchNext = useCallback(async () => {
    if (!continueAfterBatch.current) {
      setDraining(false); setPhase("PAUSED"); activeBatch.current = null; setRunningBarcodes([]); return;
    }
    const generation = runGeneration.current;
    const payload = await loadQueue();
    if (generation !== runGeneration.current) return;
    const available = payload.jobs.filter((job) => !excludedThisRun.current.has(job.jobId)).sort(prioritySort);
    const requested = requestedSingleRun.current;
    const authorized = requested
      ? [selectExactShoplingStockQueueJob(available, requested)]
      : orderStockBatchJobs(available);
    // Freeze the authoritatively selected work before the first mutation. A later
    // queue refresh may add jobs, but those require their own authorization/plan.
    if (!frozenJobs.current) {
      savedPlanIds.current = new Set(authorized.filter((job) => job.stockBatchPlan).map((job) => job.jobId));
      if (authorized.length > 50) throw new Error("운영 큐의 전체 상품·옵션 확인 범위는 한 번에 50건입니다. 이 건만 처리로 대상을 지정해 주세요.");
      if (requested && authorized[0]?.stockBatchPlan) {
        frozenJobs.current = authorized;
      } else {
        const prepared = authorized.length ? await preflightShoplingStockJobs(authorized) : null;
        if (generation !== runGeneration.current) return;
        frozenJobs.current = prepared ? retainQueueCommandPlans(authorized, prepared.jobs, prepared.products) : [];
      }
    }
    const launchable: SyncJob[] = [];
    let heldReason = "";
    for (const planned of frozenJobs.current) {
      if (excludedThisRun.current.has(planned.jobId)) continue;
      const latest = selectExactShoplingStockQueueJob(available, planned);
      // An older saved batch can have a required receipt outside this run.
      // A fresh Shopling API snapshot alone cannot prove prior A21 acceptance.
      if (Boolean(latest.stockBatchPlan) !== savedPlanIds.current.has(planned.jobId) ||
        (latest.stockBatchPlan && (latest.retransmissionRequestId !== planned.retransmissionRequestId || latest.stockBatchPlan !== planned.stockBatchPlan))) {
        throw new Error(`${planned.barcode}의 저장된 전송계획이 변경되었습니다. 운영 큐를 새로고침해 주세요.`);
      }
      const completed = latest.stockBatchPlan ? new Set(latest.confirmedStockDependencies || []) : acceptedPlanBarcodes.current;
      const blocked = missingStockPlanReceipts(planned, completed);
      if (blocked.length) {
        const message = `${planned.barcode} · 선행 옵션 ${blocked.join(", ")}의 전송 접수가 확인되지 않아 보류했습니다.`;
        excludedThisRun.current.add(planned.jobId);
        setLocalExceptions((current) => [...current, { jobId: planned.jobId, barcode: planned.barcode, outcome: "FAILED", message }]);
        heldReason = message;
        continue;
      }
      launchable.push(planned);
      break;
    }
    if (!launchable.length) {
      continueAfterBatch.current = false;
      activeBatch.current = null; setRunningBarcodes([]); setDraining(false); setPhase("DONE");
      setNotice(heldReason || (localExceptions.length || blockedRows.length
        ? "실행 가능한 운영 큐는 비었습니다. 실패/보류 건은 예외 큐에 남겨 자동 재시도하지 않습니다."
        : "운영 재고상태 큐 처리 완료 · 현재 실행 가능한 Shopling 품절·판매중 대기건이 없습니다."));
      return;
    }
    const target = launchable[0];
    const active = () => continueAfterBatch.current && generation === runGeneration.current;
    const turn = await acquireShoplingTurn("stock", target.jobId, target.barcode + " " + statusLabel(target.desiredStatus), setNotice, active);
    try {
      if (turn.waited) {
        const fresh = selectExactShoplingStockQueueJob((await loadQueue()).jobs, target);
        if (Boolean(fresh.stockBatchPlan) !== savedPlanIds.current.has(target.jobId) ||
          (fresh.stockBatchPlan && fresh.stockBatchPlan !== target.stockBatchPlan) ||
          fresh.retransmissionRequestId !== target.retransmissionRequestId) {
          throw new Error("대기 중 해당 B코드의 전송 지시가 변경되었습니다.");
        }
      }
      setNotice("Shopling 확장의 다음 작업 가능 상태를 확인하고 있습니다.");
      await waitForShoplingStockIdle();
      const plan = planShoplingStockLaunch(launchable, extensionVersionRef.current);
      const batchId = randomId("stock-sync-ops-batch");
      // Keep the operational queue on the same proven boundary as direct input:
      // exactly one B-code per extension START, including same-model options.
      const assignedJobs = plan.jobs.slice(0, 1);
      const prepared = assignedJobs.map((job, index) => ({
        ...operationalJob(job, batchId, index + 1),
      }));
      await requireShoplingAuthenticatedSession();
      await turn.begin();
      if (!continueAfterBatch.current || generation !== runGeneration.current) return;
      jobsById.current.clear(); prepared.forEach((job) => jobsById.current.set(job.jobId, job));
      setRunningBarcodes(prepared.map((job) => job.barcode));
      setPhase(plan.mode === "PARALLEL" ? "STARTING_2_LANE" : "STARTING_SINGLE");
      const startRecordPromises = new Map<string, Promise<void>>();
      for (const job of prepared) {
        const startRecord = recordSync(job, "STARTED",
          job.manualStatusOnly
            ? `운영 큐 시작 · 재고수량 미확정 수동 Shopling ${statusLabel(job.desiredStatus)} 1건 반영`
            : `운영 큐 시작 · 현재 정확재고 ${job.exactInventoryQuantity}개 기준 Shopling ${statusLabel(job.desiredStatus)} 1건 반영`,
          { operationalQueue: true, operationalBatchId: batchId, operationalLane: 1, maxConcurrentLanes: 1, strictSingleBcodeDispatch: true, desiredSince: job.desiredSince, manualStatusOnly: job.manualStatusOnly === true });
        startRecordPromises.set(job.jobId, startRecord);
        await startRecord;
      }
      activeBatch.current = {
        mode: plan.mode,
        batchId,
        jobs: prepared,
        startedJobIds: new Set(prepared.map((job) => job.jobId)),
        startRecordPromises,
        terminalJobIds: new Set<string>(),
        dispatchedAt: Date.now(),
      };
      if (generation !== runGeneration.current || !continueAfterBatch.current) return;
      turn.observeStock(prepared[0]);
      if (plan.mode === "PARALLEL") {
        window.postMessage({ type: PARALLEL_START, batchId, jobs: prepared }, window.location.origin);
        setNotice(`${prepared[0].barcode} + ${prepared[1].barcode} 운영 큐 2-Lane 시작 · 품절 우선순위로 최대 2건을 겹쳐 처리합니다.`);
      } else {
        window.postMessage({
          type: SINGLE_START,
          job: prepared[0],
        }, window.location.origin);
        setNotice(plan.compatibilitySerial
          ? `${prepared[0].barcode} · Shopling 동시작업 충돌을 막기 위해 B코드를 1건씩 순차 전송합니다.`
          : `${prepared[0].barcode} 운영 큐 1건을 단독 실행합니다.`);
      }
    } finally { await turn.close(); }
  }, [blockedRows.length, loadQueue, localExceptions.length, recordSync]);

  useEffect(() => {
    const details = panelRef.current?.closest("details");
    const polling = startInventoryPolling({
      task: () => loadQueue(false),
      active: () => !activeBatch.current && document.visibilityState === "visible" && navigator.onLine !== false && (!details || details.open),
      onError: (error) => setNotice(error instanceof Error ? error.message : "운영 큐 조회 실패"),
    });
    const wake = () => { void polling.run(); };
    wake();
    details?.addEventListener("toggle", wake);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      continueAfterBatch.current = false; runGeneration.current++;
      polling.stop(); details?.removeEventListener("toggle", wake);
      document.removeEventListener("visibilitychange", wake); window.removeEventListener("online", wake);
    };
  }, [loadQueue]);

  useEffect(() => {
    const queueReadFailed = (error: unknown) => {
      requestedSingleRun.current = null; continueAfterBatch.current = false; setDraining(false); setPhase("QUEUE_READ_FAILED");
      setNotice(error instanceof Error ? error.message : "연결 복구 전까지 다음 배정을 중지합니다.");
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin || !event.data || typeof event.data !== "object") return;
      const data = event.data as Record<string, unknown>;
      const type = String(data.type || "");
      if (type === "COMMERCE_OS_SHOPLING_STOCK_SYNC_EXTENSION_READY") {
        const version = String(data.extensionVersion || "");
        const supported = supportsAllDateStockSync(version) && supportsMallPriceDropdown(version) && supportsStockMultiSearch(version);
        extensionVersionRef.current = version;
        setExtensionVersion(version);
        setExtensionReady(supported);
        if (!supported) {
          setNotice(`Shopling 자동화 v${version || "확인 불가"}에서 여러 상품번호를 빠짐없이 검색하려면 v0.6.68 이상으로 업데이트해 주세요.`);
        }
        return;
      }
      if (type === PARALLEL_STATUS) {
        const batch = activeBatch.current;
        if (!batch || batch.mode !== "PARALLEL") return;
        const batchId = String(data.batchId || "");
        if (batchId && batchId !== batch.batchId) return;
        const nextPhase = String(data.phase || ""); if (nextPhase) setPhase(nextPhase);
        const secondJob = batch.jobs[1];
        if (data.secondStarted === true && secondJob && !batch.startedJobIds.has(secondJob.jobId)) {
          batch.startedJobIds.add(secondJob.jobId);
          const startRecord = recordSync(
            secondJob,
            "STARTED",
            secondJob.manualStatusOnly
              ? `운영 큐 ${secondJob.parallelLane || 2}번 Lane 시작 · 재고수량 미확정 수동 Shopling ${statusLabel(secondJob.desiredStatus)} 반영`
              : `운영 큐 ${secondJob.parallelLane || 2}번 Lane 시작 · 현재 정확재고 ${secondJob.exactInventoryQuantity}개 기준 Shopling ${statusLabel(secondJob.desiredStatus)} 반영`,
            {
              operationalQueue: true,
              operationalBatchId: batch.batchId,
              operationalLane: secondJob.parallelLane || 2,
              desiredSince: secondJob.desiredSince,
              manualStatusOnly: secondJob.manualStatusOnly === true,
              extensionConfirmedLaneStart: true,
              maxConcurrentLanes: batch.jobs.length,
            },
          );
          batch.startRecordPromises.set(secondJob.jobId, startRecord);
          void startRecord.catch((error) => {
            batch.startedJobIds.delete(secondJob.jobId);
            queueReadFailed(error);
          });
        }
        const secondNeverDispatched =
          secondJob &&
          data.secondStarted !== true &&
          String(data.status || "").toUpperCase() === "FAILED" &&
          ["DONE", "FIRST_START_FAILED", "COORDINATOR_TIMEOUT"].includes(nextPhase);
        if (secondNeverDispatched && !batch.terminalJobIds.has(secondJob.jobId)) {
          batch.terminalJobIds.add(secondJob.jobId);
          setNotice(`${secondJob.barcode} Lane 2는 Shopling에 시작되지 않아 원장 대기 상태로 유지했습니다. 현재 Lane 종료 후 다음 배치의 첫 작업으로 다시 배정합니다.`);
          if (batch.terminalJobIds.size === batch.jobs.length) {
            void (async () => {
              activeBatch.current = null; setRunningBarcodes([]);
              setPhase("REASSIGNING_UNSTARTED_LANE");
              await loadQueue().catch(queueReadFailed);
              window.setTimeout(() => { void launchNext().catch(queueReadFailed); }, 250);
            })();
          }
          return;
        }
        if (data.ok === false) {
          void (async () => {
            const message = String(data.message || "HF28 운영 큐 병렬 시작에 실패했습니다.");
            for (const job of batch.jobs) {
              if (batch.terminalJobIds.has(job.jobId)) continue;
              excludedThisRun.current.add(job.jobId);
              await recordSync(job, "FAILED", message, { code: String(data.code || "OPERATIONAL_PARALLEL_START_FAILED"), operationalQueue: true, operationalBatchId: batch.batchId }).catch(() => undefined);
              setLocalExceptions((current) => [...current.filter((row) => row.jobId !== job.jobId), { jobId: job.jobId, barcode: job.barcode, outcome: "FAILED", message }]);
            }
            activeBatch.current = null; setRunningBarcodes([]);
            setNotice(`${message} · 해당 건만 예외로 남기고 다음 B코드 전송을 계속합니다.`);
            setPhase("BATCH_EXCEPTION_CONTINUE");
            await loadQueue().catch(queueReadFailed);
            window.setTimeout(() => { void launchNext().catch(queueReadFailed); }, 250);
          })();
        }
        return;
      }
      if (type !== "COMMERCE_OS_SHOPLING_STOCK_SYNC_RESULT") return;
      if (data.__commerceOsStockSyncBridgeHF27 !== true || data.extensionVersion !== extensionVersionRef.current
        || !["SUCCEEDED", "UNCERTAIN", "FAILED"].includes(String(data.outcome))) return;
      const raw = data as unknown as ResultMessage;
      const batch = activeBatch.current;
      const result = batch || raw.job?.stockBatchPlan ? verifyStockPlanTerminal(raw) : raw;
      if (batch && !(Number(result.finishedAt) >= batch.dispatchedAt)) return;
      if (!batch) {
        const queuedJob = jobsById.current.get(result.jobId) || null;
        const replayJob = result.job || null;
        const exactOperationalReplay = Boolean(
          queuedJob &&
            replayJob?.operationalQueue === true &&
            queuedJob.jobId === replayJob.jobId &&
            queuedJob.barcode === replayJob.barcode &&
            queuedJob.productKind === replayJob.productKind &&
            queuedJob.desiredStatus === replayJob.desiredStatus,
        );
        if (!exactOperationalReplay || !queuedJob) return;

        const replayKey = `${result.jobId}:${result.outcome}:${Number(result.finishedAt || 0)}`;
        if (handledResults.current.has(replayKey)) return;
        handledResults.current.add(replayKey);
        void (async () => {
          try {
            await recordSync(
              queuedJob,
              result.outcome,
              result.message || "",
              {
                ...(result.evidence && typeof result.evidence === "object" && !Array.isArray(result.evidence)
                  ? (result.evidence as Record<string, unknown>)
                  : { extensionEvidence: result.evidence ?? null }),
                recoveredTerminalReplay: true,
                recoveredWithoutShoplingResend: true,
              },
              result.finishedAt,
            );
            await loadQueue();
            setNotice(
              `${queuedJob.barcode} 저장된 Shopling ${result.outcome} 결과를 재전송 없이 원장에 복구 기록했습니다.`,
            );
          } catch (error) {
            handledResults.current.delete(replayKey);
            setPhase("RESULT_PERSIST_FAILED");
            setNotice(
              error instanceof Error
                ? error.message
                : "저장된 Shopling 결과의 원장 복구 기록에 실패했습니다.",
            );
          }
        })();
        return;
      }
      const assignedJob = batch.jobs.find((job) => job.jobId === result.jobId);
      if (!assignedJob || batch.terminalJobIds.has(assignedJob.jobId)
        || result.job?.barcode !== assignedJob.barcode || result.job.desiredStatus !== assignedJob.desiredStatus
        || result.job.parallelBatchId !== batch.batchId) return;
      const resultKey = `${result.jobId}:${result.outcome}:${Number(result.finishedAt || 0)}`;
      if (handledResults.current.has(resultKey)) return;
      const job = assignedJob;
      handledResults.current.add(resultKey);
      batch.terminalJobIds.add(job.jobId);
      void (async () => {
        try {
          await batch.startRecordPromises.get(job.jobId);
          await recordSync(job, result.outcome, result.message || "", result.evidence, result.finishedAt);
          excludedThisRun.current.add(job.jobId);
          if (result.outcome === "SUCCEEDED" && !savedPlanIds.current.has(job.jobId)) acceptedPlanBarcodes.current.add(job.barcode);
          if (result.outcome !== "SUCCEEDED") {
            const exceptionOutcome: Exclude<SyncOutcome, "STARTED"> = result.outcome;
            setLocalExceptions((current) => [...current.filter((row) => row.jobId !== job.jobId), { jobId: job.jobId, barcode: job.barcode, outcome: exceptionOutcome, message: result.message || "원인 확인 필요" }]);
          }
          if (batch.terminalJobIds.size < batch.jobs.length) {
            setNotice(`${job.barcode} ${result.outcome} · 같은 배치의 다른 Lane 결과를 기다리며 창 닫힘 여부는 무시합니다.`); return;
          }
          activeBatch.current = null; setRunningBarcodes([]);
          await loadQueue();
          if (requestedSingleRun.current) {
            requestedSingleRun.current = null;
            continueAfterBatch.current = false;
            setDraining(false);
            const succeeded = result.outcome === "SUCCEEDED";
            setTerminalSummary({
              barcode: job.barcode,
              outcome: result.outcome,
              message: result.message || (succeeded ? "Shopling 전송 접수가 완료되었습니다." : "원인 확인이 필요합니다."),
              finishedAt: Number(result.finishedAt || Date.now()),
              preSearchBlocked: isPreSearchDateFailure(result.message || "", result.evidence),
            });
            setPhase(succeeded ? "SINGLE_DONE" : "SINGLE_EXCEPTION");
            setNotice(succeeded
              ? `${job.barcode} 단건 처리 완료 · 다른 대기건은 실행하지 않았습니다.`
              : `${job.barcode} 단건 처리 종료 · 실패/불확실 결과를 예외 큐에 남겼으며 자동 재시도하지 않습니다.`);
          } else {
            setNotice(
              result.outcome !== "SUCCEEDED"
                ? "현재 운영 배치의 예외 건은 분리 기록했습니다. 다음 대기 B코드를 자동으로 이어서 배정합니다."
                : "현재 운영 배치의 Shopling 전송 접수 완료 · 다음 대기건을 자동으로 이어서 배정합니다.",
            );
            window.setTimeout(() => { void launchNext().catch(queueReadFailed); }, 250);
          }
        } catch (error) {
          handledResults.current.delete(resultKey); continueAfterBatch.current = false;
          requestedSingleRun.current = null;
          activeBatch.current = null; setRunningBarcodes([]); setDraining(false); setPhase("RESULT_PERSIST_FAILED");
          setNotice(error instanceof Error ? error.message : "운영 큐 결과 저장 실패");
        }
      })();
    };
    window.addEventListener("message", onMessage);
    window.postMessage({ type: "COMMERCE_OS_SHOPLING_STOCK_SYNC_EXTENSION_PING" }, window.location.origin);
    return () => window.removeEventListener("message", onMessage);
  }, [launchNext, loadQueue, recordSync]);
  const startDrain = async () => {
    setNotice("");
    if (!extensionReady) { setNotice("재고상태 확장프로그램이 연결되어야 운영 큐를 실행할 수 있습니다."); return; }
    if (draining || continueAfterBatch.current || activeBatch.current) { setNotice("이미 운영 재고상태 큐가 실행 중입니다."); return; }
    if (report?.state !== "READY") { setNotice("정확재고 원장이 READY가 아니므로 Shopling 자동송신을 시작하지 않습니다."); return; }
    setTerminalSummary(null);
    handledResults.current.clear(); excludedThisRun.current.clear(); setLocalExceptions([]);
    frozenJobs.current = null; acceptedPlanBarcodes.current.clear(); runGeneration.current += 1;
    requestedSingleRun.current = null;
    continueAfterBatch.current = true; setDraining(true); setPhase("QUEUE_DRAIN_START");
    try { await launchNext(); }
    catch (error) { continueAfterBatch.current = false; setDraining(false); setPhase("START_FAILED"); setNotice(error instanceof Error ? error.message : "운영 큐 시작 실패"); }
  };
  const startOne = async (job: SyncJob) => {
    setNotice("");
    if (!extensionReady) { setNotice("재고상태 확장프로그램이 연결되어야 단건 실행할 수 있습니다."); return; }
    if (draining || continueAfterBatch.current || activeBatch.current) { setNotice("이미 운영 재고상태 큐가 실행 중입니다."); return; }
    if (report?.state !== "READY") { setNotice("정확재고 원장이 READY가 아니므로 단건 송신을 시작하지 않습니다."); return; }
    setTerminalSummary(null);
    handledResults.current.clear(); excludedThisRun.current.clear(); setLocalExceptions([]);
    frozenJobs.current = null; acceptedPlanBarcodes.current.clear(); runGeneration.current += 1;
    requestedSingleRun.current = {
      jobId: job.jobId,
      barcode: job.barcode,
      desiredStatus: job.desiredStatus,
      desiredSince: job.desiredSince,
    };
    continueAfterBatch.current = true; setDraining(true); setPhase("SINGLE_QUEUE_START");
    try { await launchNext(); }
    catch (error) {
      requestedSingleRun.current = null; continueAfterBatch.current = false;
      setDraining(false); setPhase("SINGLE_START_FAILED");
      setNotice(error instanceof Error ? error.message : "운영 큐 단건 시작 실패");
    }
  };
  const recoverKnownTerminal = async (job: SyncJob) => {
    setNotice("");
    if (!isKnownTerminalRecoveryJob(job)) {
      setNotice(`알려진 ${job.barcode} 완료 결과와 현재 작업이 일치하지 않아 복구하지 않았습니다.`);
      return;
    }
    if (draining || activeBatch.current) {
      setNotice(`실행 중인 Shopling 작업이 끝난 뒤 ${job.barcode} 완료 결과를 복구해 주세요.`);
      return;
    }
    setRecoveringKnownTerminalJobId(job.jobId);
    try {
      const response = await fetch("/api/inventory-stock-control/sync", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          action: KNOWN_TERMINAL_RECOVERY_ACTION,
          retransmissionRequestId: job.retransmissionRequestId,
          jobId: job.jobId,
          barcode: job.barcode,
          productKind: job.productKind,
          desiredStatus: job.desiredStatus,
          desiredSince: job.desiredSince,
        }),
      });
      const payload = await response.json().catch(() => ({})) as { ok?: boolean; message?: string };
      if (!response.ok || !payload.ok) {
        throw new Error(payload.message || `${job.barcode} 완료 결과를 원장에 복구하지 못했습니다.`);
      }
      await loadQueue();
      setNotice(payload.message || `${job.barcode} 완료 결과를 Shopling 재전송 없이 복구했습니다.`);
    } catch (error) {
      setPhase("RESULT_PERSIST_FAILED");
      setNotice(error instanceof Error ? error.message : `${job.barcode} 완료 결과 복구에 실패했습니다.`);
    } finally {
      setRecoveringKnownTerminalJobId("");
    }
  };
  const pauseAfterCurrent = () => {
    runGeneration.current += 1;
    continueAfterBatch.current = false;
    setNotice(activeBatch.current ? "현재 실행 중인 Lane은 끝까지 기록하고, 그 다음 대기건부터 자동배정을 중지합니다." : "운영 큐 자동배정을 중지했습니다.");
    if (!activeBatch.current) { setDraining(false); setPhase("PAUSED"); }
  };
  return (
    <section ref={panelRef} className="rounded-2xl border border-sky-200 bg-sky-50 p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span className="text-xs font-black tracking-[0.12em] text-sky-800">OPERATION QUEUE · B-CODE → SHOPLING · SERIAL</span>
          <h2 className="mt-1 text-xl font-black text-slate-950">실제 운영 재고상태 자동 큐</h2>
          <p className="mt-2 max-w-5xl text-sm leading-6 text-slate-600">Commerce OS 정확재고가 만든 syncNeeded와 사용자가 B코드로 명시한 품절·판매중 지시를 실행 대상으로 사용합니다. B코드를 1건씩 순차 처리하고, 각 B코드의 Shopling A21 처리화면 시작이 확인되면 Commerce OS 책임을 종결한 뒤 다음 건을 배정합니다. 마켓별 최종 결과는 Shopling에서 계속 처리합니다.</p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs font-black">
          <span className={`rounded-full border px-3 py-1.5 ${extensionReady ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-amber-300 bg-amber-50 text-amber-900"}`}>{extensionReady ? `확장 연결됨${extensionVersion ? ` · v${extensionVersion}` : ""}` : "확장 연결 대기"}</span>
          <span className={`rounded-full border px-3 py-1.5 ${report?.state === "READY" ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-rose-300 bg-rose-50 text-rose-800"}`}>원장 {report?.state || "조회 대기"}</span>
        </div>
      </div>
      {notice ? <div role="status" className="mt-4 rounded-xl border border-sky-200 bg-white px-4 py-3 text-sm font-bold text-slate-800">{notice}</div> : null}
      {terminalSummary ? <div role="status" className={`mt-4 rounded-xl border px-4 py-4 ${terminalSummary.outcome === "SUCCEEDED" ? "border-emerald-300 bg-emerald-50 text-emerald-950" : "border-rose-300 bg-rose-50 text-rose-950"}`}>
        <div className="text-base font-black">{terminalSummary.barcode} 작업 종료 · {terminalSummary.outcome === "SUCCEEDED" ? "성공" : "실패/확인 필요"}</div>
        <div className="mt-2 text-sm font-bold">Shopling 전송 접수: {terminalSummary.outcome === "SUCCEEDED" ? "완료" : terminalSummary.preSearchBlocked ? "미접수 · 상품 검색 전에 안전 차단" : "확인 필요"}</div>
        <div className="mt-1 text-sm">자동 재시도: 안 함 · {new Date(terminalSummary.finishedAt).toLocaleString("ko-KR")}</div>
        <div className="mt-2 text-xs leading-5">{terminalSummary.message}</div>
      </div> : null}
      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-sky-200 bg-white p-4"><div className="text-xs font-bold text-slate-500">실행 가능 대기</div><div className="mt-1 text-2xl font-black text-slate-950">{report ? jobs.length : "—"}</div></div>
        <div className="rounded-xl border border-sky-200 bg-white p-4"><div className="text-xs font-bold text-slate-500">현재 B코드</div><div className="mt-1 text-lg font-black text-slate-950">{runningBarcodes.length ? runningBarcodes.join(" + ") : "없음"}</div></div>
        <div className="rounded-xl border border-sky-200 bg-white p-4"><div className="text-xs font-bold text-slate-500">차단/확인 필요</div><div className="mt-1 text-2xl font-black text-slate-950">{report ? blockedRows.length + localExceptions.length : "—"}</div></div>
        <div className="rounded-xl border border-sky-200 bg-white p-4"><div className="text-xs font-bold text-slate-500">운영 단계</div><div className="mt-1 text-sm font-black text-slate-950">{phaseLabel(phase)}</div></div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => void startDrain()} disabled={draining || !extensionReady || report?.state !== "READY" || !jobs.length} className="rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-black text-white hover:bg-sky-800 disabled:bg-slate-400">현재 대기건 자동처리</button>
        <button type="button" onClick={pauseAfterCurrent} disabled={!draining} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-black text-slate-700 hover:bg-slate-50 disabled:text-slate-400">현재 배치 후 중지</button>
        <button type="button" onClick={() => void loadQueue().catch((error) => setNotice(error instanceof Error ? error.message : "큐 새로고침 실패"))} className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-black text-slate-700 hover:bg-slate-50">큐 새로고침</button>
      </div>
      <div className="mt-4 overflow-x-auto rounded-xl border border-sky-200 bg-white">
        <table className="min-w-[900px] text-left text-xs">
          <thead className="bg-sky-100/70 text-slate-600"><tr><th className="px-3 py-3">우선순위 / B코드</th><th className="px-3 py-3">형태</th><th className="px-3 py-3 text-right">정확재고</th><th className="px-3 py-3">목표상태</th><th className="px-3 py-3">상태전환 시점</th><th className="px-3 py-3">실행</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {jobs.map((job, index) => <tr key={job.jobId}>
              <td className="px-3 py-3"><span className="mr-2 rounded-full bg-slate-100 px-2 py-1 font-black">{index + 1}</span><strong className="font-mono text-slate-950">{job.barcode}</strong><span className="ml-2 text-slate-500">{job.productName}</span></td>
              <td className="px-3 py-3 font-bold">{kindLabel(job.productKind)}</td><td className="px-3 py-3 text-right font-black">{job.inventoryQuantityKnown === false || job.manualStatusOnly ? "미확정" : `${job.exactInventoryQuantity}개`}</td>
              <td className={`px-3 py-3 font-black ${job.desiredStatus === "SOLD_OUT" ? "text-rose-700" : "text-emerald-700"}`}>{job.manualStatusOnly ? "판매중(수동)" : statusLabel(job.desiredStatus)}</td>
              <td className="px-3 py-3 text-slate-600">{new Date(job.desiredSince).toLocaleString("ko-KR")}</td>
              <td className="px-3 py-3">{isKnownTerminalRecoveryJob(job) ? <button type="button" onClick={() => void recoverKnownTerminal(job)} disabled={draining || recoveringKnownTerminalJobId === job.jobId || report?.state !== "READY"} className="whitespace-nowrap rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 font-black text-emerald-800 hover:bg-emerald-100 disabled:border-slate-200 disabled:text-slate-400">{recoveringKnownTerminalJobId === job.jobId ? "복구 확인 중" : "완료 결과 복구"}</button> : <button type="button" onClick={() => void startOne(job)} disabled={draining || !extensionReady || report?.state !== "READY"} className="whitespace-nowrap rounded-lg border border-sky-300 bg-white px-3 py-2 font-black text-sky-800 hover:bg-sky-50 disabled:border-slate-200 disabled:text-slate-400">이 건만 처리</button>}</td>
            </tr>)}
            {!jobs.length ? <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-500">{report ? "현재 실행 가능한 Shopling 재고상태 대기건이 없습니다." : "조회 전이거나 연결이 지연되어 대기건을 확인할 수 없습니다."}</td></tr> : null}
          </tbody>
        </table>
      </div>
      {(blockedRows.length > 0 || localExceptions.length > 0) ? <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
        <h3 className="text-sm font-black text-amber-950">예외 큐 · 자동 재시도 금지</h3>
        <div className="mt-2 space-y-2 text-xs text-amber-950">
          {blockedRows.map((row) => <div key={`blocked:${row.barcode}`} className="rounded-lg bg-white px-3 py-2"><strong>{row.barcode}</strong> · {statusLabel(row.desiredStatus)} · {row.syncBlockReason || "수동 확인 필요"}</div>)}
          {localExceptions.map((row) => <div key={`local:${row.jobId}`} className="rounded-lg bg-white px-3 py-2"><strong>{row.barcode}</strong> · {row.outcome} · {row.message}</div>)}
        </div>
      </div> : null}
      <p className="mt-3 text-xs leading-5 text-slate-500">화면과 이 실행 영역이 보일 때만 큐를 자동 조회합니다. 정상 상태는 30초 간격이며, 실패하면 최대 3분까지 간격을 늘립니다. 실제 송신은 위 버튼으로 승인하며 쓰기 요청은 자동 재시도하지 않습니다.</p>
    </section>
  );
}
