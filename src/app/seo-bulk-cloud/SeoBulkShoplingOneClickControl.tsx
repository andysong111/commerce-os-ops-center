"use client";

import { readSeoHandoffJobs, verifySeoEnqueue } from "@/lib/seoBatchHandoff";

import { createHandoffToken, probeExtension, handoffToExtension } from "@/lib/seoMarketBrowserBridge";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  findActiveMarketAutoRunOverlap,
  marketAutoContinuationAllowed,
  remainingMarketAutoRunIds,
} from "@/lib/shoplingMarketAutoResumePolicy";

const SEO_RUN_API = "/api/seo-run-jobs";
const AUTO_API = "/api/shopling-market-auto-orchestration";
const LIFECYCLE_API = "/api/seo-listing-lifecycle";
const PENDING_STORAGE_KEY = "commerceOs.shoplingMarketAutoHandoff.v0330";
const LATEST_EXTENSION_DOWNLOAD =
  "/api/shopling-market-group-canary/v0351/download";
const POLL_MS = 4_000;
const HANDOFF_RECOVERY_MS = 15_000;

type UnknownRecord = Record<string, unknown>;
type SeoRunRow = {
  run_id: string;
  batch_id: string;
  launch_item_id: string;
  status: string;
  registration_status: string;
  registration_job_id: string;
  model_number: string;
  product_name: string;
  run_created_at: string;
  updated_at: string;
};

type DeliveryPreparationCandidate = {
  launchItemId: string;
  modelNumber: string;
  productName: string;
  dispatchToday: boolean;
  runId?: string;
};

type PipelineMode = "full_pipeline" | "market_only";

type AutoRow = {
  id: string;
  state: string;
  run_ids: unknown;
  error_message: string;
  result: unknown;
  created_at: string;
  updated_at: string;
};

class RequestError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "RequestError";
    this.status = status;
  }
}

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

function runTimestamp(row: SeoRunRow) {
  const parsed = Date.parse(text(row.run_created_at || row.updated_at));
  return Number.isFinite(parsed) ? parsed : 0;
}

function deliveryPreparationCandidates(value: unknown) {
  const preparation = record(value);
  return (Array.isArray(preparation.candidates)
    ? preparation.candidates
    : []
  )
    .map(record)
    .map(
      (row): DeliveryPreparationCandidate => ({
        launchItemId: text(row.launchItemId),
        modelNumber: text(row.modelNumber),
        productName: text(row.productName),
        dispatchToday: row.dispatchToday === true,
        runId: text(row.runId) || undefined,
      }),
    )
    .filter((row) => row.launchItemId);
}

async function requestJson(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    credentials: "same-origin",
    cache: "no-store",
  });
  const body = record(await response.json().catch(() => ({})));
  if (!response.ok || body.ok !== true) {
    throw new RequestError(
      text(body.message) || text(body.error) || `HTTP ${response.status}`,
      response.status,
    );
  }
  return body;
}

async function createOrResumeOrchestration(
  mode: PipelineMode,
  runIds: string[],
  token: string,
) {
  return requestJson(AUTO_API, {
    method: "POST",
    body: JSON.stringify({
      action: mode === "market_only" ? "create_market_only" : "create",
      runIds,
      handoffToken: token,
    }),
  });
}

async function reconnectOrchestration(orchestrationId: string, token: string) {
  return requestJson(AUTO_API, {
    method: "POST",
    body: JSON.stringify({
      action: "reconnect",
      orchestrationId,
      handoffToken: token,
    }),
  });
}

function stateLabel(state: string) {
  return (
    {
      waiting_upload: "Shopling 업로드 대기",
      uploading: "Shopling 업로드 중",
      market_ready: "마켓전송 준비",
      market_claimed: "브라우저 에이전트 연결",
      market_running: "마켓전송 중",
      completed: "Shopling 업로드 + 마켓전송 완료",
      completed_with_exceptions: "완료 · 일부 예외 확인필요",
      exception: "예외",
      cancelled: "취소",
    }[state] ?? state
  ) || "대기";
}

function terminalState(state: string) {
  return ["completed", "completed_with_exceptions", "exception", "cancelled"].includes(state);
}

export default function SeoBulkShoplingOneClickControl() {
  const [jobs, setJobs] = useState<SeoRunRow[]>([]);
  const [orchestrations, setOrchestrations] = useState<AutoRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false);
  const [batchNotice, setBatchNotice] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [bridgeReady, setBridgeReady] = useState<boolean | null>(null);
  const [receiptCovered, setReceiptCovered] = useState<string[]>([]);
  const [receiptResume, setReceiptResume] = useState<string[]>([]);
  const [scheduledRunIds, setScheduledRunIds] = useState<string[]>([]);
  const [scheduleReason, setScheduleReason] = useState("");
  const [preparationCandidates, setPreparationCandidates] = useState<
    DeliveryPreparationCandidate[]
  >([]);
  const [preparationInventoryCount, setPreparationInventoryCount] = useState(0);
  const [preparationTargetCount, setPreparationTargetCount] = useState(0);
  const handoffRecoveryInFlightRef = useRef(false);

  const checkBridge = useCallback(async () => {
    setError("");
    setMessage("브라우저 에이전트 연결을 확인합니다…");
    const available = await probeExtension();
    setBridgeReady(available);
    if (available) {
      setMessage("브라우저 에이전트 연결 확인 완료 · 아직 상품 전송은 시작하지 않았습니다.");
      return;
    }
    setMessage("");
    setError(
      "Shopling Market Sender v0.3.51 설치 후 Commerce OS를 새로고침하고 로그인된 Shopling 관리자 탭을 열어 주세요.",
    );
  }, []);

  const load = useCallback(async () => {
    try {
      const [runsBody, autoBody] = await Promise.all([
        requestJson(SEO_RUN_API),
        requestJson(AUTO_API),
      ]);
      if (!Array.isArray(runsBody.jobs)) throw new Error("SEO 작업 목록을 확인할 수 없습니다.");
      setJobs(runsBody.jobs as SeoRunRow[]);
      setOrchestrations(
        Array.isArray(autoBody.orchestrations)
          ? (autoBody.orchestrations as AutoRow[])
          : [],
      );
      try {
        const lifecycleBody = await requestJson(LIFECYCLE_API);
        const scheduledRun = record(lifecycleBody.scheduledRun);
        setReceiptCovered(Array.isArray(scheduledRun.receiptItemIds) ? scheduledRun.receiptItemIds.map(text) : []);
        setReceiptResume(Array.isArray(scheduledRun.receiptResumeRunIds) ? scheduledRun.receiptResumeRunIds.map(text) : []);
        setScheduledRunIds(
          Array.isArray(scheduledRun.runIds)
            ? scheduledRun.runIds.map(text).filter(Boolean)
            : [],
        );
        setScheduleReason(text(scheduledRun.reasonCode));
        const preparation = record(scheduledRun.deliveryPreparation);
        setPreparationCandidates(
          deliveryPreparationCandidates(preparation),
        );
        setPreparationInventoryCount(
          Math.max(0, Number(preparation.currentInventoryCount) || 0),
        );
        setPreparationTargetCount(
          Math.max(0, Number(preparation.queueTargetCount) || 0),
        );
      } catch {
        // 수명주기 계획 조회가 일시 실패해도 기존 등록/재전송 복구 기능은 유지한다.
        setScheduledRunIds([]);
        setScheduleReason("LIFECYCLE_STATUS_UNAVAILABLE");
        setPreparationCandidates([]);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "원클릭 상태 조회 실패");
    }
  }, []);

  const latestBatchId = useMemo(() => {
    const newest = [...jobs]
      .filter((job) => text(job.batch_id))
      .sort((left, right) => runTimestamp(right) - runTimestamp(left))[0];
    return text(newest?.batch_id);
  }, [jobs]);
  const latestBatchRuns = useMemo(
    () => jobs.filter((job) => text(job.batch_id) === latestBatchId),
    [jobs, latestBatchId],
  );
  const readyRuns = useMemo(
    () =>
      latestBatchRuns.filter(
        (job) => job.status === "ready" && job.registration_status === "idle",
      ),
    [latestBatchRuns],
  );
  const marketOnlyRuns = useMemo(
    () =>
      jobs.filter(job => job.status === "ready" && job.registration_status === "success" && text(job.registration_job_id) &&
        (receiptCovered.includes(job.launch_item_id) ? receiptResume.includes(job.run_id) : latestBatchRuns.includes(job))),
    [jobs, latestBatchRuns, receiptCovered, receiptResume],
  );
  const latest = orchestrations[0] ?? null;
  const automaticTargetCount = useMemo(
    () =>
      new Set([
        ...scheduledRunIds,
        ...marketOnlyRuns.map((row) => row.run_id),
      ]).size + preparationCandidates.length,
    [marketOnlyRuns, preparationCandidates.length, scheduledRunIds],
  );

  const retryPendingHandoff = useCallback(async () => {
    if (handoffRecoveryInFlightRef.current) return;
    handoffRecoveryInFlightRef.current = true;
    try {
      let pending: UnknownRecord = {};
      try {
        pending = record(JSON.parse(window.localStorage.getItem(PENDING_STORAGE_KEY) || "{}"));
      } catch {
        window.localStorage.removeItem(PENDING_STORAGE_KEY);
      }
      let orchestrationId = text(pending.orchestrationId);
      let token = text(pending.token);
      let mode: PipelineMode = pending.mode === "market_only" ? "market_only" : "full_pipeline";
      let runIds = Array.isArray(pending.runIds)
        ? pending.runIds.map(text).filter(Boolean)
        : [];
      const continuationMode: PipelineMode = pending.continuationMode === "market_only"
        ? "market_only"
        : "full_pipeline";
      let continuationRunIds = Array.isArray(pending.continuationRunIds)
        ? pending.continuationRunIds.map(text).filter(Boolean)
        : [];
      let continuationStartedCount = 0;

      const autoBody = await requestJson(AUTO_API);
      const currentOrchestrations = Array.isArray(autoBody.orchestrations)
        ? (autoBody.orchestrations as AutoRow[])
        : [];
      setOrchestrations(currentOrchestrations);
      if (orchestrationId) {
        const current = currentOrchestrations.find((row) => text(row.id) === orchestrationId);
        if (current && terminalState(text(current.state))) {
          if (!continuationRunIds.length) {
            window.localStorage.removeItem(PENDING_STORAGE_KEY);
            return;
          }
          if (!marketAutoContinuationAllowed(current.state)) {
            window.localStorage.removeItem(PENDING_STORAGE_KEY);
            setError("기존 원클릭 작업이 예외·취소로 끝나 신규 등록을 안전하게 중단했습니다.");
            return;
          }
          continuationStartedCount = continuationRunIds.length;
          mode = continuationMode;
          runIds = continuationRunIds;
          continuationRunIds = [];
          orchestrationId = "";
          token = createHandoffToken();
          window.localStorage.setItem(
            PENDING_STORAGE_KEY,
            JSON.stringify({
              mode,
              runIds,
              token,
              predecessorOrchestrationId: text(current.id),
              continuationStartedAt: Date.now(),
            }),
          );
          setMessage(
            `기존 원클릭 작업 완료 확인 · 대기 중인 신규 ${runIds.length}개를 자동으로 이어서 등록합니다…`,
          );
        }
      }

      if (!orchestrationId && !runIds.length) {
        const active = currentOrchestrations.find(
          (row) => !terminalState(text(row.state)),
        );
        if (!active) return;
        orchestrationId = text(active.id);
        runIds = Array.isArray(active.run_ids)
          ? active.run_ids.map(text).filter(Boolean)
          : [];
        continuationRunIds = remainingMarketAutoRunIds(
          continuationRunIds,
          runIds,
        );
        mode = text(record(active.result).mode) === "market_only"
          ? "market_only"
          : "full_pipeline";
        window.localStorage.setItem(
          PENDING_STORAGE_KEY,
          JSON.stringify({
            mode,
            runIds,
            orchestrationId,
            token: "",
            continuationMode,
            continuationRunIds,
            recoveredAt: Date.now(),
          }),
        );
      }

      if (orchestrationId && !token) {
        const available = await probeExtension();
        setBridgeReady(available);
        if (!available) return;

        token = createHandoffToken();
        const recovered = await reconnectOrchestration(orchestrationId, token);
        if (recovered.terminal === true) {
          if (!continuationRunIds.length) {
            window.localStorage.removeItem(PENDING_STORAGE_KEY);
            return;
          }
          if (!marketAutoContinuationAllowed(recovered.state)) {
            window.localStorage.removeItem(PENDING_STORAGE_KEY);
            setError("기존 원클릭 작업이 예외·취소로 끝나 신규 등록을 안전하게 중단했습니다.");
            return;
          }
          continuationStartedCount = continuationRunIds.length;
          mode = continuationMode;
          runIds = continuationRunIds;
          continuationRunIds = [];
          orchestrationId = "";
          token = createHandoffToken();
          window.localStorage.setItem(
            PENDING_STORAGE_KEY,
            JSON.stringify({
              mode,
              runIds,
              token,
              predecessorOrchestrationId: text(recovered.orchestrationId),
              continuationStartedAt: Date.now(),
            }),
          );
        } else if (recovered.activeAgent === true || recovered.needsHandoff === false) {
          runIds = Array.isArray(recovered.runIds)
            ? recovered.runIds.map(text).filter(Boolean)
            : runIds;
          window.localStorage.setItem(
            PENDING_STORAGE_KEY,
            JSON.stringify({
              mode,
              runIds,
              orchestrationId,
              token: "",
              continuationMode,
              continuationRunIds,
              recoveredAt: Date.now(),
            }),
          );
          setMessage(
            continuationRunIds.length
              ? `브라우저 에이전트가 기존 원클릭 작업을 처리 중입니다. 종료 후 신규 ${continuationRunIds.length}개를 자동 등록합니다.`
              : "브라우저 에이전트가 원클릭 마켓전송을 계속 처리하고 있습니다.",
          );
          return;
        }
        if (orchestrationId && text(recovered.handoffToken) !== token) {
          throw new Error("원클릭 자동 재연결 확인값이 일치하지 않습니다.");
        }
        if (orchestrationId) {
          runIds = Array.isArray(recovered.runIds)
            ? recovered.runIds.map(text).filter(Boolean)
            : runIds;
          window.localStorage.setItem(
            PENDING_STORAGE_KEY,
            JSON.stringify({
              mode,
              runIds,
              orchestrationId,
              token,
              continuationMode,
              continuationRunIds,
              recoveredAt: Date.now(),
            }),
          );
        }
      }

      if (!orchestrationId) {
        const body = await createOrResumeOrchestration(mode, runIds, token);
        orchestrationId = text(body.orchestrationId);
        if (!orchestrationId) return;
        window.localStorage.setItem(
          PENDING_STORAGE_KEY,
          JSON.stringify({
            mode,
            runIds,
            orchestrationId,
            token,
            continuationMode,
            continuationRunIds,
            continuationStartedAt: continuationStartedCount ? Date.now() : undefined,
          }),
        );
      }
      const available = await probeExtension();
      setBridgeReady(available);
      if (!available) return;
      if (await handoffToExtension(orchestrationId, token)) {
        window.localStorage.setItem(
          PENDING_STORAGE_KEY,
          JSON.stringify({
            mode,
            runIds,
            orchestrationId,
            token,
            continuationMode,
            continuationRunIds,
            handedOffAt: Date.now(),
          }),
        );
        setMessage(
          continuationStartedCount
            ? `기존 작업 완료 → 신규 ${continuationStartedCount}개 Shopling 등록·마켓전송 자동 연결 완료`
            : mode === "market_only"
            ? "마켓전송만 재개 연결 완료 · 기존 SEO와 Shopling 상품등록은 다시 실행하지 않습니다."
            : "브라우저 에이전트 연결 복구 완료 · Shopling 업로드 후 마켓전송까지 자동으로 이어집니다.",
        );
      }
    } catch (retryError) {
      const preserveQueuedContinuation =
        retryError instanceof RequestError &&
        retryError.status === 409 &&
        retryError.message.includes("마켓전송 작업이 이미 진행 중") &&
        Boolean(window.localStorage.getItem(PENDING_STORAGE_KEY));
      if (
        retryError instanceof RequestError &&
        retryError.status < 500 &&
        !preserveQueuedContinuation
      ) {
        window.localStorage.removeItem(PENDING_STORAGE_KEY);
      }
      if (preserveQueuedContinuation) {
        setMessage("기존 작업 종료를 기다린 뒤 신규 등록을 자동 재시도합니다.");
      }
      setError(
        retryError instanceof Error
          ? retryError.message
          : "저장된 원클릭 작업 재연결 실패",
      );
    } finally {
      handoffRecoveryInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(() => {
      void load();
      void retryPendingHandoff();
    }, 0);
    const timer = window.setInterval(() => void load(), POLL_MS);
    const reconnectTimer = window.setInterval(
      () => void retryPendingHandoff(),
      HANDOFF_RECOVERY_MS,
    );
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      window.clearInterval(reconnectTimer);
    };
  }, [load, retryPendingHandoff]);

  const startPipeline = useCallback(async (
    mode: PipelineMode,
    targets: SeoRunRow[],
    knownBridgeAvailability?: boolean,
  ) => {
    if (!targets.length || busy) return;
    setBusy(true);
    setError("");
    setMessage("최신 브라우저 에이전트 연결을 확인합니다…");
    const runIds = targets.map((row) => row.run_id);
    let available = knownBridgeAvailability ?? false;
    let attemptedOverlapRecovery = false;

    const resumeActiveOverlap = async (activeInput: unknown) => {
      attemptedOverlapRecovery = true;
      const active = record(activeInput);
      const orchestrationId = text(active.id);
      const activeRunIds = Array.isArray(active.run_ids)
        ? active.run_ids.map(text).filter(Boolean)
        : [];
      const continuationRunIds = remainingMarketAutoRunIds(
        runIds,
        activeRunIds,
      );
      const continuationMessage = continuationRunIds.length
        ? ` · 종료 후 신규 ${continuationRunIds.length}개 자동 등록 대기`
        : "";
      const activeMode: PipelineMode = text(record(active.result).mode) === "market_only"
        ? "market_only"
        : "full_pipeline";
      if (!orchestrationId) return false;
      if (!available) {
        window.localStorage.setItem(
          PENDING_STORAGE_KEY,
          JSON.stringify({
            mode: activeMode,
            runIds: activeRunIds,
            orchestrationId,
            token: "",
            continuationMode: mode,
            continuationRunIds,
            recoveredAt: Date.now(),
          }),
        );
        setMessage(
          `기존 원클릭 작업 ${orchestrationId.slice(0, 8)}이 이미 같은 상품을 처리 중입니다. 새 중복 작업은 만들지 않았습니다${continuationMessage}.`,
        );
        setError(
          "Shopling Market Sender v0.3.51과 로그인된 Shopling 관리자 탭을 연결하면 기존 작업을 불러옵니다. 처음에는 확장프로그램에서 1개 시험 전송을 시작하세요.",
        );
        await load();
        return true;
      }

      const token = createHandoffToken();
      const recovered = await reconnectOrchestration(orchestrationId, token);
      if (recovered.terminal === true) {
        if (!continuationRunIds.length) {
          window.localStorage.removeItem(PENDING_STORAGE_KEY);
          setMessage("기존 원클릭 작업이 방금 종료되었습니다. 현황을 새로 확인했습니다.");
          await load();
          return true;
        }
        if (!marketAutoContinuationAllowed(recovered.state)) {
          window.localStorage.removeItem(PENDING_STORAGE_KEY);
          setMessage("기존 작업이 정상 완료되지 않아 신규 등록을 시작하지 않았습니다.");
          setError("기존 원클릭 작업의 예외·취소 원인을 먼저 확인해야 합니다.");
          await load();
          return true;
        }
        const continuationToken = createHandoffToken();
        window.localStorage.setItem(
          PENDING_STORAGE_KEY,
          JSON.stringify({
            mode,
            runIds: continuationRunIds,
            token: continuationToken,
            predecessorOrchestrationId: orchestrationId,
            continuationStartedAt: Date.now(),
          }),
        );
        setMessage(
          `기존 작업 완료 확인 · 신규 ${continuationRunIds.length}개 등록을 자동으로 시작합니다…`,
        );
        await retryPendingHandoff();
        return true;
      }
      if (recovered.activeAgent === true || recovered.needsHandoff === false) {
        window.localStorage.setItem(
          PENDING_STORAGE_KEY,
          JSON.stringify({
            mode: activeMode,
            runIds: activeRunIds,
            orchestrationId,
            token: "",
            continuationMode: mode,
            continuationRunIds,
            recoveredAt: Date.now(),
          }),
        );
        setMessage(
          `기존 원클릭 작업 ${orchestrationId.slice(0, 8)}을 브라우저 에이전트가 계속 처리하고 있습니다. 새 중복 작업은 만들지 않았습니다${continuationMessage}.`,
        );
        await load();
        return true;
      }
      if (text(recovered.handoffToken) !== token) {
        throw new Error("기존 원클릭 작업 재연결 확인값이 일치하지 않습니다.");
      }
      const recoveredRunIds = Array.isArray(recovered.runIds)
        ? recovered.runIds.map(text).filter(Boolean)
        : activeRunIds;
      window.localStorage.setItem(
        PENDING_STORAGE_KEY,
        JSON.stringify({
          mode: activeMode,
          runIds: recoveredRunIds,
          orchestrationId,
          token,
          continuationMode: mode,
          continuationRunIds,
          recoveredAt: Date.now(),
        }),
      );
      let handed = false;
      for (let attempt = 0; attempt < 4 && !handed; attempt += 1) {
        if (attempt) await new Promise((resolve) => window.setTimeout(resolve, 700));
        handed = await handoffToExtension(orchestrationId, token);
      }
      if (!handed) {
        throw new Error(
          "기존 서버 작업은 보존됐지만 확장프로그램 인계 확인을 받지 못했습니다. 이 페이지를 유지하면 자동 재연결을 시도합니다.",
        );
      }
      window.localStorage.setItem(
        PENDING_STORAGE_KEY,
        JSON.stringify({
          mode: activeMode,
          runIds: recoveredRunIds,
          orchestrationId,
          token,
          continuationMode: mode,
          continuationRunIds,
          handedOffAt: Date.now(),
        }),
      );
      setMessage(
        `기존 원클릭 작업 ${orchestrationId.slice(0, 8)} 재연결 완료 · 같은 상품의 새 중복 작업 없이 이어서 처리합니다${continuationMessage}.`,
      );
      await load();
      return true;
    };

    try {
      available = knownBridgeAvailability ?? await probeExtension();
      setBridgeReady(available);
      const autoBody = await requestJson(AUTO_API);
      const currentOrchestrations = Array.isArray(autoBody.orchestrations)
        ? (autoBody.orchestrations as AutoRow[])
        : [];
      setOrchestrations(currentOrchestrations);
      const activeOverlap = findActiveMarketAutoRunOverlap(
        currentOrchestrations,
        runIds,
      );
      if (activeOverlap && await resumeActiveOverlap(activeOverlap)) return;

      const token = createHandoffToken();
      setMessage(
        mode === "market_only"
          ? `${targets.length}개 상품은 SEO·Shopling 재등록 없이 마켓전송만 재개합니다…`
          : `${targets.length}개 상품의 Shopling 업로드 + 마켓전송 원클릭 작업을 서버에 등록합니다…`,
      );
      window.localStorage.setItem(
        PENDING_STORAGE_KEY,
        JSON.stringify({ mode, runIds, token, createdAt: Date.now() }),
      );
      const body = await createOrResumeOrchestration(mode, runIds, token);
      const orchestrationId = text(body.orchestrationId);
      if (!orchestrationId || text(body.handoffToken) !== token) {
        throw new Error("원클릭 작업 인계 확인값이 일치하지 않습니다.");
      }
      window.localStorage.setItem(
        PENDING_STORAGE_KEY,
        JSON.stringify({ mode, runIds, orchestrationId, token, createdAt: Date.now() }),
      );
      if (!available) {
        setMessage(
          `${Number(body.acceptedCount || targets.length)}개 상품의 Shopling 작업을 서버에 등록했습니다. 브라우저 에이전트가 연결되는 즉시 같은 작업을 자동 인계해 마켓전송까지 이어갑니다.`,
        );
        setError(
          "Shopling Market Sender v0.3.51과 로그인된 Shopling 관리자 탭을 연결하면 기존 작업을 불러옵니다. 처음에는 확장프로그램에서 1개 시험 전송을 시작하세요.",
        );
        await load();
        return;
      }
      let handed = false;
      for (let attempt = 0; attempt < 4 && !handed; attempt += 1) {
        if (attempt) await new Promise((resolve) => window.setTimeout(resolve, 700));
        handed = await handoffToExtension(orchestrationId, token);
      }
      if (!handed) {
        throw new Error("서버 작업은 생성됐지만 확장프로그램 인계 확인을 받지 못했습니다. 이 페이지를 유지하면 자동 재연결을 시도합니다.");
      }
      window.localStorage.setItem(
        PENDING_STORAGE_KEY,
        JSON.stringify({ mode, runIds, orchestrationId, token, handedOffAt: Date.now() }),
      );
      setMessage(
        mode === "market_only"
          ? `${Number(body.acceptedCount || targets.length)}개 상품·${Number(body.verifiedGoodsKeyCount || targets.length * 6)}개 기존 goods_key 검증 완료 · 마켓전송만 진행합니다.`
          : `${Number(body.acceptedCount || targets.length)}개 상품 인계 완료 · 이제 Shopling 업로드 → 도매1~소매2 마켓전송까지 자동 진행합니다.`,
      );
      await load();
    } catch (startError) {
      if (
        !attemptedOverlapRecovery &&
        startError instanceof RequestError &&
        startError.status === 409 &&
        startError.message.includes("같은 상품의 마켓전송 작업이 이미 진행 중")
      ) {
        try {
          const autoBody = await requestJson(AUTO_API);
          const currentOrchestrations = Array.isArray(autoBody.orchestrations)
            ? (autoBody.orchestrations as AutoRow[])
            : [];
          const activeOverlap = findActiveMarketAutoRunOverlap(
            currentOrchestrations,
            runIds,
          );
          if (activeOverlap && await resumeActiveOverlap(activeOverlap)) return;
        } catch (recoveryError) {
          setError(
            recoveryError instanceof Error
              ? recoveryError.message
              : "기존 원클릭 작업 재연결 실패",
          );
          return;
        }
      }
      if (startError instanceof RequestError && startError.status < 500) {
        window.localStorage.removeItem(PENDING_STORAGE_KEY);
      }
      setError(startError instanceof Error ? startError.message : "원클릭 작업 시작 실패");
    } finally {
      setBusy(false);
    }
  }, [busy, load, retryPendingHandoff]);

  const start = useCallback(
    () => startPipeline("full_pipeline", readyRuns),
    [readyRuns, startPipeline],
  );
  const startMarketOnly = useCallback(
    () => startPipeline("market_only", marketOnlyRuns),
    [marketOnlyRuns, startPipeline],
  );

  const startScheduledOperation = useCallback(async () => {
    if (preparingRef.current || preparing || busy) return;
    preparingRef.current = true;
    setPreparing(true);
    setBatchNotice("");
    setError("");
    setMessage("재고·판매·마켓 빈자리를 확인하고 SEO 배달준비 재고를 보충합니다…");
    try {
      const planBody = await requestJson(LIFECYCLE_API, {
        method: "POST",
        body: JSON.stringify({ action: "prepare_scheduled_run" }),
      });
      const scheduledRun = record(planBody.scheduledRun);
      const preparation = record(scheduledRun.deliveryPreparation);
      const candidates = deliveryPreparationCandidates(preparation);
      const plannedIds = Array.isArray(scheduledRun.runIds)
        ? scheduledRun.runIds.map(text).filter(Boolean)
        : [];
      setPreparationCandidates(candidates);
      setPreparationInventoryCount(
        Math.max(0, Number(preparation.currentInventoryCount) || 0),
      );
      setPreparationTargetCount(
        Math.max(0, Number(preparation.queueTargetCount) || 0),
      );

      const needsBridge =
        plannedIds.length > 0 ||
        candidates.some((candidate) => candidate.dispatchToday) ||
        marketOnlyRuns.length > 0 || (Array.isArray(scheduledRun.receiptResumeRunIds) && scheduledRun.receiptResumeRunIds.length > 0);
      let bridgeAvailable = true;
      if (needsBridge) {
        setMessage("오늘 배달 전 브라우저 에이전트 연결을 확인합니다…");
        bridgeAvailable = await probeExtension();
        setBridgeReady(bridgeAvailable);
      }

      const generatedDispatchIds = new Set<string>();
      if (candidates.length) {
        const batchId = `seo-bulk-daily-${crypto.randomUUID()}`;
        const runCreatedAt = new Date().toISOString();
        const requestedRuns = candidates.map((candidate) => {
          const runId = candidate.runId || `seo-run-${crypto.randomUUID()}`;
          const dispatchToday = candidate.dispatchToday;
          if (dispatchToday) generatedDispatchIds.add(runId);
          return {
            id: candidate.launchItemId,
            runId,
            batchId,
            runCreatedAt,
            autoQueueShoplingRegistration: dispatchToday,
          };
        });
        const enqueueBody = await requestJson(SEO_RUN_API, {
          method: "POST",
          body: JSON.stringify({
            action: "enqueue",
            batchId,
            runs: requestedRuns,
          }),
        });
        const { accepted, reasons } = verifySeoEnqueue(requestedRuns, enqueueBody);
        setBatchNotice("키워드 생성 접수 " + accepted.size + "개" +
          (reasons.length ? " · 제외 " + reasons.length + "개 · " + reasons.join(", ") : ""));
        for (const runId of generatedDispatchIds) {
          if (!accepted.has(runId)) generatedDispatchIds.delete(runId);
        }
      }

      setScheduledRunIds(plannedIds);
      setScheduleReason(text(scheduledRun.reasonCode));
      const plannedSet = new Set([...plannedIds, ...generatedDispatchIds]);
      const coveredNow = new Set(Array.isArray(scheduledRun.receiptItemIds) ? scheduledRun.receiptItemIds.map(text) : []);
      const resumeSet = new Set([
        ...marketOnlyRuns.filter(r => !coveredNow.has(r.launch_item_id)).map(r => r.run_id),
        ...(Array.isArray(scheduledRun.receiptResumeRunIds) ? scheduledRun.receiptResumeRunIds.map(text) : []),
      ]);
      const targets = await readSeoHandoffJobs<SeoRunRow>(
        [...plannedSet, ...resumeSet],
        query => requestJson(SEO_RUN_API + "?" + query),
      );
      setJobs(current => [
        ...current.filter(row => !plannedSet.has(row.run_id) && !resumeSet.has(row.run_id)),
        ...targets,
      ]);
      if (targets.some(row => !["queued", "running", "ready"].includes(row.status) ||
          !["idle", "submitting", "queued", "running", "success"].includes(row.registration_status) ||
          (resumeSet.has(row.run_id) && (row.registration_status !== "success" || !row.registration_job_id)))) {
        throw new Error("준비 중 상품 상태가 변경됐습니다. 해당 회차의 키워드 또는 샵플링 접수를 먼저 확인하세요.");
      }
      if (!targets.length) {
        const reasonCode = text(scheduledRun.reasonCode);
        setMessage(
          candidates.length
            ? "오늘 전송할 대상은 없습니다. 접수된 상품은 SEO 준비 목록에서 확인할 수 있습니다."
            : reasonCode.startsWith("SHOPLING_PRODUCT_DB_")
            ? "Shopling 상품 DB 1만 개 한도 때문에 새 상품코드 생성은 멈췄습니다. 기존 등록상품의 마켓전송은 계속 가능합니다."
            : reasonCode === "RELIST_FRESH_CODE_PREPARATION_REQUIRED"
              ? "재도전 상품은 기존 코드 삭제 확인, 90일 휴지 완료, 새 SEO RUN 준비가 모두 끝나야 새 상품코드 6개로 등록됩니다."
            : reasonCode === "MARKET_CAPACITY_BLOCKED"
            ? "마켓 등록한도 확인이 끝나지 않아 안전하게 멈췄습니다. 잘못 등록하지는 않았습니다."
            : "오늘 새로 진행하거나 이어서 처리할 상품이 없습니다.",
        );
        return;
      }
      const onlyResume = targets.every(r => resumeSet.has(r.run_id) && !plannedSet.has(r.run_id));
      await startPipeline(onlyResume ? "market_only" : "full_pipeline", targets, bridgeAvailable);
    } catch (startError) {
      setMessage("");
      setError(
        startError instanceof Error
          ? startError.message
          : "오늘 자동운영 준비에 실패했습니다.",
      );
    } finally {
      preparingRef.current = false;
      setPreparing(false);
    }
  }, [busy, marketOnlyRuns, preparing, startPipeline]);

  return (
    <section id="seo-portfolio-one-click" className="mx-auto mt-5 max-w-[1500px] scroll-mt-6 px-5">
      <div className="rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 via-white to-cyan-50 p-5 shadow-sm">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.16em] text-emerald-700">
              COMMERCE OS · ONE CLICK SHOPLING PIPELINE
            </p>
            <h2 className="mt-1 text-xl font-black">오늘 자동운영 원클릭</h2>
            <p className="mt-1 text-sm text-slate-600">
              SEO 배달준비 재고를 먼저 채우고, 오늘 빈 슬롯만큼 Shopling 업로드와 마켓전송까지 이어서 처리합니다.
            </p>
            <div className="mt-2 flex flex-wrap gap-2 text-xs font-bold">
              <a
                href={LATEST_EXTENSION_DOWNLOAD}
                className="rounded-lg border border-emerald-300 bg-white px-3 py-2 text-emerald-800"
              >
                최신 확장 v0.3.51 다운로드
              </a>
              <button
                type="button"
                disabled={busy}
                onClick={() => void checkBridge()}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-700 disabled:opacity-40"
              >
                연결 다시 확인
              </button>
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:min-w-[330px]">
            <button
              type="button"
              disabled={busy || preparing || automaticTargetCount === 0}
              onClick={() => void startScheduledOperation()}
              className="rounded-xl bg-emerald-700 px-6 py-4 text-base font-black text-white shadow-sm disabled:opacity-40"
            >
              {busy || preparing
                ? "오늘 작업 준비·연결 중…"
                : `오늘 자동운영 1번 실행 (${automaticTargetCount})`}
            </button>
            <p className="text-center text-xs font-bold text-slate-500">
              재고 동기화가 끝난 뒤 하루 1회만 누르면 됩니다.
            </p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 text-xs font-bold">
          <span className="rounded-full bg-white px-3 py-1 ring-1 ring-emerald-200">
            오늘 배달 {scheduledRunIds.length + preparationCandidates.filter((row) => row.dispatchToday).length}개
          </span>
          <span className="rounded-full bg-cyan-100 px-3 py-1 text-cyan-900 ring-1 ring-cyan-200">
            새 배달준비 {preparationCandidates.length}개
          </span>
          <span className="rounded-full bg-white px-3 py-1 ring-1 ring-emerald-200">
            준비 재고 {preparationInventoryCount}/{preparationTargetCount}개
          </span>
          <span className="rounded-full bg-amber-100 px-3 py-1 text-amber-900 ring-1 ring-amber-200">
            마켓전송만 재개 가능 {marketOnlyRuns.length}개
          </span>
          <span className={`rounded-full px-3 py-1 ${bridgeReady === true ? "bg-emerald-100 text-emerald-800" : bridgeReady === false ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-600"}`}>
            브라우저 에이전트 {bridgeReady === true ? "연결 완료" : bridgeReady === false ? "연결 필요" : "확인 대기"}
          </span>
          {latest ? (
            <span className={`rounded-full px-3 py-1 ${terminalState(text(latest.state)) ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"}`}>
              최근 원클릭 · {stateLabel(text(latest.state))}
            </span>
          ) : null}
        </div>
        <details className="mt-4 rounded-xl border border-slate-200 bg-white/70 p-3 text-xs">
          <summary className="cursor-pointer font-bold text-slate-600">문제 발생 때만 쓰는 보조 버튼</summary>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || readyRuns.length === 0}
              onClick={() => void start()}
              className="rounded-lg border border-emerald-300 bg-white px-3 py-2 font-bold text-emerald-800 disabled:opacity-40"
            >
              샵플링 일괄 대량등록 및 마켓전송 ({readyRuns.length})
            </button>
            <button
              type="button"
              disabled={busy || marketOnlyRuns.length === 0}
              onClick={() => void startMarketOnly()}
              className="rounded-lg border border-amber-300 bg-white px-3 py-2 font-bold text-amber-800 disabled:opacity-40"
            >
              기존 등록상품 마켓전송만 재개 ({marketOnlyRuns.length})
            </button>
            <span className="self-center text-slate-500">계산 상태: {scheduleReason || "확인 중"}</span>
          </div>
        </details>
        {marketOnlyRuns.length ? (
          <p className="mt-3 text-xs font-bold text-amber-800">
            이 버튼은 최신 작업묶음의 기존 goods_key만 사용합니다. SEO 생성과 Shopling 상품등록은 다시 실행하지 않습니다.
          </p>
        ) : null}
        {batchNotice ? <p role="status" className="mt-3 text-sm font-bold text-slate-800">{batchNotice}</p> : null}
        {message ? <p className="mt-3 text-sm font-bold text-emerald-800">{message}</p> : null}
        {error ? <p className="mt-3 text-sm font-bold text-rose-700">{error}</p> : null}
        {latest?.error_message ? (
          <p className="mt-2 text-xs font-bold text-rose-700">최근 예외: {latest.error_message}</p>
        ) : null}
      </div>
    </section>
  );
}
