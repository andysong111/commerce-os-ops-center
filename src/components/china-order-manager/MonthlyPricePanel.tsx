"use client";

import { useEffect, useRef, useState } from "react";
import { MONTHLY_PRICE_POLICY, MONTHLY_PRICE_EXTENSION_VERSION } from "@/lib/monthlyPriceContract";
import type { MonthlyPriceCandidate, MonthlyPricePlan } from "@/lib/monthlyPriceCore";
import { monthlyPriceBridge, type BridgeReply } from "@/lib/monthlyPriceBridge";
import { acquireShoplingTurn, ShoplingWriteResponseError, type ShoplingTurn } from "@/lib/shoplingCardTurn";
import { receiptPriceCoverage } from "@/lib/receiptPriceCoverage";
import type { ReceiptOnSaleRow } from "@/lib/receiptOnSaleCore";
import { readInboundOnSale, reviewInboundOnSale, runInboundReceiptOnSaleSync } from "@/lib/inboundReceiptOnSaleSync";
import { FixedSellingCostPanel } from "./FixedSellingCostPanel";
import { ReceiptOnSalePanel } from "./ReceiptOnSalePanel";
import { INTERNAL_PRICE_GROUP_MALLS } from "@/lib/internalChinaPriceGroupPolicy";

type Transmission = { token: string; fingerprint: string; claimedAt: string; batchId?: string; result?: string; completionBasis?: "SHOPLING_SUBMIT" };
type Item = { id: string; goodsKey: string; state: string; fixedPriceCodes?: string[]; candidate: MonthlyPriceCandidate; plan: MonthlyPricePlan | null; writeIndex: number; errorCode: string | null; transmission: Transmission | null };
type Snapshot = { run: { id: string; month: string; policy: string; warnings: string[] } | null; items: Item[] };
const endpoint = "/api/china-order-manager/monthly-price";
const mallNames = new Map(Object.values(INTERNAL_PRICE_GROUP_MALLS).flat().map(mall => [mall.mallKey, mall.mallName]));
function deferredMarketResult(item: Item) {
  return item.state === "RESENDING" && (item.errorCode === "MONTHLY_PRICE_RELIST_REQUIRED" ||
    (item.errorCode === "MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED" && (!item.transmission?.batchId ||
      ["BATCH_HISTORY_MISSING", "BATCH_TERMINAL_REVIEW_REQUIRED"].includes(item.transmission.result ?? ""))));
}
const STATE: Record<string, string> = { QUEUED: "대기", PREPARED: "예상 변경안 준비됨", WRITING: "반영 결과 확인 필요", VERIFY_PENDING: "가격 재조회 중", VERIFIED: "샵플링 반영 확인", RESENDING: "쇼핑몰 수정전송 중", TRANSMITTED: "전송 종료 · 마켓 확인 대기", HELD: "현재가 유지", BLOCKED: "변경 제외 · 확인 필요", UNCERTAIN: "불확실 · 재전송 차단" };
function describe(code: string) {
  if (code === "MONTHLY_PRICE_LOGIN_WINDOW_CLOSED") return "샵플링 전용 창이 닫혔습니다. 예상 가격 계산 버튼으로 다시 열 수 있습니다.";
  if (code === "MONTHLY_PRICE_LOGIN_WAIT_TIMEOUT") return "전용 창에서 로그인 완료를 확인하지 못했습니다. 로그인 후 예상 가격 계산을 이어가세요.";
  if (code === "MONTHLY_PRICE_PRICE_TABLE_MISSING") return "해당 샵플링 상품의 쇼핑몰별 가격표를 읽지 못했습니다. 상품번호와 가격 설정 화면을 확인해 주세요.";
  if (code === "MONTHLY_PRICE_EXTENSION_UPDATE_REQUIRED") return `아래 A21 확장프로그램 ${MONTHLY_PRICE_EXTENSION_VERSION}으로 업데이트한 뒤 이 화면을 새로고침해 주세요.`;
  if (code === "MONTHLY_PRICE_GROUP_REQUIRED_FOR_DECREASE") return "판매가를 낮추려면 이 상품의 도매·소매 가격그룹을 확인하세요.";
  if (code === "MONTHLY_PRICE_FIXED_COST_KEEP") return "판매원가 고정 · 기존 마켓 판매가 유지";
  if (code === "MONTHLY_PRICE_ONSALE_REQUIRED") return "이번 차시 B코드의 판매중 전송과 샵플링 판매중 상태를 확인한 후 가격을 반영하세요.";
  if (/EXTENSION|HISTORY_MISSING/.test(code)) return `A21 확장프로그램 ${MONTHLY_PRICE_EXTENSION_VERSION} 설치·새로고침이 필요하거나 이전 전송기록을 확인해야 합니다.`;
  if (/SOURCE_CHANGED|CLOSED_DRAFT_CHANGED/.test(code)) return "입고·원가 근거가 실행 시작 후 변경되었습니다. 이전 변경 결과를 확인한 뒤 새 기준으로 진행해야 합니다.";
  if (/RECEIPT|FINAL_COST|CONFIRMED_COST|CAPTURED_COST/.test(code)) return "입고확정 수량과 최종 원가 근거를 대조하지 못했습니다. 가격을 임의로 계산하지 않았습니다.";
  if (/GROUP|MAPPING|SCOPE|UNITS|OPTION/.test(code)) return "가격그룹·상품/옵션 연결·묶음 수량을 안전하게 확정하지 못해 변경을 제외했습니다.";
  if (/BUSY/.test(code)) return "다른 창 또는 다른 월에서 같은 상품을 처리 중입니다. 중복 실행하지 않았습니다.";
  if (/PREVIEW_REQUIRED/.test(code)) return "아직 예상 변경안을 만들지 않은 상품이 있습니다. 먼저 모든 대상의 예상 가격을 확인하세요.";
  if (/RELIST_PRODUCT_STILL_EXISTS/.test(code)) return "Shopling에 상품이 아직 남아 있어 구형 중복 종료를 차단했습니다. 먼저 품절·삭제 결과를 확인하세요.";
  if (/RELIST_RETIRE/.test(code)) return "구형 중복 종료 조건을 확인하지 못했습니다. 재등록 필요 상태와 삭제 완료 여부를 다시 확인하세요.";
  if (/RELIST_REQUIRED/.test(code)) return "마켓 전송이 실패했습니다. 해당 상품의 후속 처리는 보류합니다.";
  if (/READBACK|UNCERTAIN|MARKET_RESULT/.test(code)) return "실제 반영 결과를 확정하지 못했습니다. 완료 처리하거나 무조건 다시 전송하지 않습니다.";
  if (/LOGIN|DOM|BROWSER|CURRENT_PRICE|MALL|SHOPLING_TAB/.test(code)) return "샵플링 로그인 세션 또는 현재 가격행을 확인하지 못했습니다. 가격 변경을 보호했습니다.";
  return "자동 처리를 멈췄습니다. 아래 확인 코드를 확인하세요.";
}
function collectFailureCodes(report: Record<string, unknown>) {
  const rows = Array.isArray(report.items) ? report.items as Record<string, unknown>[] : [];
  const values = [report, ...rows].flatMap((row) => Array.isArray(row.failureCodes) ? row.failureCodes : []);
  return [...new Set(values.map(String).filter((code) => /^[A-Z][A-Z0-9_:-]{2,80}$/.test(code)))];
}
async function postMonthlyPrice(payload: Record<string, unknown>) {
  const result = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, policy: MONTHLY_PRICE_POLICY }), signal: AbortSignal.timeout(65000), cache: "no-store" });
  const data = await result.json();
  if (!data.ok && typeof data.code === "string" && data.code.startsWith("MONTHLY_PRICE_")) throw new ShoplingWriteResponseError(data.code);
  if (!result.ok || !data.ok) throw new Error(data.code || "MONTHLY_PRICE_REQUEST_FAILED");
  return data;
}
export function MonthlyPricePanel({ month, draftId, ready, children }: { month: string; draftId?: string; ready: boolean; children?: React.ReactNode }) {
  return <MonthlyPricePanelForMonth key={draftId ?? month} month={month} draftId={draftId} ready={ready}>{children}</MonthlyPricePanelForMonth>;
}
function MonthlyPricePanelForMonth({ month, draftId, ready, children }: { month: string; draftId?: string; ready: boolean; children?: React.ReactNode }) {
  const scopeQuery = draftId ? "&draftId=" + encodeURIComponent(draftId) : "";
  function api(payload: Record<string, unknown>) {
    return postMonthlyPrice({ ...payload, month, draftId });
  }
  const [snapshot, setSnapshot] = useState<Snapshot>({ run: null, items: [] });
  const [receiptRows, setReceiptRows] = useState<ReceiptOnSaleRow[] | null>(null);
  const [stockBusy, setStockBusy] = useState(false);
  const [coordinating, setCoordinating] = useState(false);
  const coordinator = useRef<AbortController | null>(null);
  const autoKey = "commerce:receipt-transmit:" + draftId;
  const coverage = receiptPriceCoverage(receiptRows ?? [], snapshot.items);
  const acceptedBarcodes = new Set(receiptRows?.filter(row => row.state === "ACCEPTED").map(row => row.barcode));
  function canApplyPrice(item: Item) {
    const options = item.candidate.options;
    return !draftId || (options.length > 0 && options.every(option => acceptedBarcodes.has(option.barcode)));
  }
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [progress, setProgress] = useState("");
  const [retireConfirmId, setRetireConfirmId] = useState("");
  const generation = useRef(0), running = useRef(false);
  useEffect(() => {
    generation.current += 1;
    const current = generation.current;
    running.current = false;
    void fetch(`${endpoint}?month=${encodeURIComponent(month)}${scopeQuery}`, { cache: "no-store" }).then((r) => r.json()).then((data) => {
      if (generation.current === current && data.ok) setSnapshot(data);
    }).catch(() => {});
    return () => { generation.current += 1; running.current = false; coordinator.current?.abort(); };
  }, [month, scopeQuery]);
  function update(item: Item) { setSnapshot((value) => ({ ...value, items: value.items.map((old) => old.id === item.id ? item : old) })); }
  async function bridgeReady() {
    setProgress("확장프로그램 연결 확인");
    const bridge = await monthlyPriceBridge("PING", {}, 3000);
    if (bridge.version !== MONTHLY_PRICE_EXTENSION_VERSION && bridge.version !== "0.5.32" && bridge.version !== "0.5.31" && bridge.version !== "0.5.30" && bridge.version !== "0.5.26") {
      throw new Error("MONTHLY_PRICE_EXTENSION_UPDATE_REQUIRED");
    }
  }
  async function refreshRun(runId?: string) {
    const suffix = runId ? `&runId=${encodeURIComponent(runId)}` : "";
    const result = await fetch(`${endpoint}?month=${encodeURIComponent(month)}${scopeQuery}${suffix}`, { cache: "no-store" });
    const data = await result.json();
    if (!result.ok || !data.ok) throw new Error(data.code || "MONTHLY_PRICE_REQUEST_FAILED");
    setSnapshot(data);
    return data as Snapshot;
  }
  async function retireDeletedRelist(item: Item) {
    if (!snapshot.run || busy) return;
    setBusy(true); setError(""); setProgress(`${item.goodsKey} · Shopling 삭제 상태를 확인합니다.`);
    try {
      const result = await api({
        action: "retireDeletedRelist",
        itemId: item.id,
        runId: snapshot.run.id,
        confirmation: "CONFIRM_DELETED_LEGACY_LISTING_RETIREMENT",
      });
      update({ ...item, ...result.item });
      setRetireConfirmId("");
      setProgress(`${item.goodsKey} · Shopling 삭제 상태 확인 · 구형 중복상품으로 월 원장에서 종료했습니다.`);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "MONTHLY_PRICE_RELIST_RETIRE_FAILED";
      setError(code);
      setProgress(`${item.goodsKey} · ${describe(code)}`);
    } finally {
      setBusy(false);
    }
  }
  async function preparePreview(recheckBlocked = false) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(""); setProgress("");
    const current = generation.current;
    const active = () => running.current && generation.current === current;
    async function waitForLogin(expired = false) {
      setProgress("샵플링 전용 창에서 로그인해 주세요. 로그인이 확인되면 남은 상품의 예상가를 자동으로 계산합니다.");
      await monthlyPriceBridge("LOGIN_OPEN", { expired }, 15000);
      const deadline = Date.now() + 5 * 60_000;
      while (active() && Date.now() < deadline) {
        const { loginState } = await monthlyPriceBridge("LOGIN_STATUS", {}, 10000);
        if (!active()) return false;
        if (loginState === "READY") return true;
        if (loginState === "CLOSED") throw new Error("MONTHLY_PRICE_LOGIN_WINDOW_CLOSED");
        if (loginState !== "WAITING") throw new Error("MONTHLY_PRICE_LOGIN_WINDOW_REQUIRED");
        await new Promise(resolve => window.setTimeout(resolve, 1500));
      }
      if (active()) throw new Error("MONTHLY_PRICE_LOGIN_WAIT_TIMEOUT");
      return false;
    }
    let turn: ShoplingTurn | undefined;
    try {
      turn = await acquireShoplingTurn("preview", "preview:" + (draftId || month), "예상 가격 조회", setProgress, active);
      if (!active()) return;
      await bridgeReady();
      if (!active() || !await waitForLogin() || !active()) return;
      setProgress("입고 원장·실제 원가·현재 판매가를 읽어 예상 변경안을 계산합니다. 아직 가격은 변경하지 않습니다.");
      let data: Snapshot;
      if (recheckBlocked && snapshot.run) {
        data = await api({ action: "resumePreflight", runId: snapshot.run.id }) as Snapshot;
      } else if (snapshot.run && snapshot.items.length) {
        data = await refreshRun(snapshot.run.id);
      } else {
        data = await api({ action: "start", month }) as Snapshot;
      }
      if (!active()) return;
      setSnapshot(data);
      if (!data.run) throw new Error("MONTHLY_PRICE_RUN_REQUIRED");
      const runId = data.run.id;
      for (const initial of data.items) {
        if (!active()) break;
        if (initial.state !== "QUEUED") continue;
        let item = initial;
        setProgress(`예상가 계산 · ${item.candidate.productName} · ${item.goodsKey}`);
        try {
          const read = () => turn!.price("READ", { goodsKey: item.goodsKey });
          let reply: BridgeReply;
          try { reply = await read(); } catch (cause) {
            if (!(cause instanceof Error) || cause.message !== "MONTHLY_PRICE_SHOPLING_LOGIN_REQUIRED") throw cause;
            if (!active() || !await waitForLogin(true) || !active()) return;
            reply = await read();
          }
          if (!active()) return;
          const observation = reply.observation;
          if (!active()) break;
          const result = await api({ action: "prepare", itemId: item.id, runId, observation });
          item = { ...item, ...result.item };
          if (generation.current === current) update(item);
        } catch (itemError) {
          const code = itemError instanceof Error ? itemError.message : "MONTHLY_PRICE_ITEM_FAILED";
          if (generation.current === current) {
            setError(code);
            setProgress(`${item.goodsKey} · ${describe(code)}`);
            await refreshRun(runId).catch(() => {});
          }
          return;
        }
      }
      if (active()) {
        const latest = await refreshRun(runId);
        const pending = latest.items.filter((item) => item.state === "QUEUED").length;
        const prepared = latest.items.filter((item) => item.state === "PREPARED").length;
        setProgress(pending
          ? `예상가 계산이 중단되었습니다. 남은 ${pending}상품을 다시 확인하면 이어서 계산합니다.`
          : `예상 변경안 준비 완료 · 실제 변경 예정 ${prepared}상품`);
      }
    } catch (cause) {
      if (generation.current === current) setError(cause instanceof Error ? cause.message : "MONTHLY_PRICE_FAILED");
    } finally {
      await turn?.close().catch(() => setProgress("샵플링 대기열 종료 기록을 다시 확인합니다."));
      if (generation.current === current) { running.current = false; setBusy(false); }
    }
  }
  async function applyChanges(resumeExistingRun = false, batch?: { data: Snapshot; accepted: Set<string>; existingOnly: boolean }) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(""); setProgress("");
    const current = generation.current;
    const active = () => running.current && generation.current === current;
    let turn: ShoplingTurn | undefined;
    try {
      turn = await acquireShoplingTurn("price", "price:" + (draftId || month), "가격·옵션 전송", setProgress, active);
      if (!active()) return;
      await bridgeReady();
      if (!active()) return;
      let data = (turn.waited && batch?.data.run ? await refreshRun(batch.data.run.id) : batch?.data) ?? (resumeExistingRun && snapshot.run
        ? await api({ action: "resumePreflight", month, runId: snapshot.run.id }) as Snapshot
        : await refreshRun(snapshot.run?.id));
      if (resumeExistingRun && generation.current === current) setSnapshot(data);
      if (!data.run) throw new Error("MONTHLY_PRICE_RUN_REQUIRED");
      const runId = data.run.id;
      const unpreviewed = data.items.filter((item) => item.state === "QUEUED").length;
      if (unpreviewed && !resumeExistingRun) throw new Error("MONTHLY_PRICE_PREVIEW_REQUIRED");

      let historyMissingSkipped = 0;
      let waitingForOnSale = 0;
      let interruptedAt = "";
      let interruption: Error | undefined;
      const newBatchId = crypto.randomUUID();
      const newBatchItems: Item[] = [];
      const existingBatchIds = new Set<string>();
      const legacyResending: Item[] = [];
      const terminalFailureCodes = new Set<string>();
      let inconsistentTerminalRows = 0;

      const updateFromApi = (result: { item?: Partial<Item> & { id?: string; duplicate?: boolean } }, fallback: Item) => {
        const next = { ...fallback, ...(result.item ?? {}) } as Item;
        if (generation.current === current) update(next);
        return next;
      };

      for (const initial of data.items) {
        if (!active()) break;
        let item = initial;
        const step = async (action: string, extra: Record<string, unknown> = {}, read = true) => {
          const observation = read ? (await turn!.price("READ", { goodsKey: item.goodsKey })).observation : undefined;
          if (!active()) return { ...item, duplicate: undefined as boolean | undefined };
          const execute = () => api({ action, itemId: item.id, runId, observation, ...extra });
          const result = action === "write" ? await turn!.write(execute) : await execute();
          item = updateFromApi(result, item);
          return { ...item, duplicate: result.item?.duplicate as boolean | undefined };
        };

        if (batch?.existingOnly && item.state !== "RESENDING") continue;
        const unchangedReceipt = draftId && item.state === "HELD" && item.plan?.pricingBasis === "RECEIVED_COST" &&
          item.plan.writes.length === 0 && item.plan.targets.length > 0 && !item.transmission;
        if (item.state === "BLOCKED" || (item.state === "HELD" && !unchangedReceipt) || item.state === "TRANSMITTED" || deferredMarketResult(item)) continue;
        setProgress(`${item.candidate.productName} · ${item.goodsKey} · 샵플링 원장 가격 반영`);
        try {
          if (item.state === "QUEUED") {
            if (!resumeExistingRun) continue;
            await step("prepare");
          }
          const saleReady = batch ? item.candidate.options.length > 0 && item.candidate.options.every(option => batch.accepted.has(option.barcode)) : canApplyPrice(item);
          if ((unchangedReceipt || ["PREPARED", "VERIFY_PENDING", "VERIFIED"].includes(item.state)) && !saleReady) {
            waitingForOnSale++;
            continue;
          }
          while (active() && item.state === "PREPARED") await step("write");
          if (!active()) break;
          if (unchangedReceipt || ["VERIFY_PENDING", "UNCERTAIN", "WRITING"].includes(item.state)) await step("verify");
          if (!active()) break;

          if (item.state === "VERIFIED") {
            const claim = await step("resendClaim", { batchId: newBatchId }, true);
            if (claim.duplicate === false && item.transmission?.batchId === newBatchId) newBatchItems.push(item);
          } else if (item.state === "RESENDING" && item.transmission) {
            if (item.transmission.batchId) existingBatchIds.add(item.transmission.batchId);
            else legacyResending.push(item);
          }
        } catch (itemError) {
          const code = itemError instanceof Error ? itemError.message : "MONTHLY_PRICE_ITEM_FAILED";
          if (code === "MONTHLY_PRICE_FIXED_COST_KEEP") return "판매원가 고정 · 기존 마켓 판매가 유지";
  if (code === "MONTHLY_PRICE_ONSALE_REQUIRED") {
            waitingForOnSale++;
            continue;
          }
          interruption = new Error(code);
          interruptedAt = `${item.goodsKey} · ${describe(code)}`;
          if (generation.current === current) {
            setError(code);
            setProgress(interruptedAt);
          }
          break;
        }
      }

      const applyTerminalBatchReport = async (report: Record<string, unknown>, batchItems: Item[]) => {
        for (const code of collectFailureCodes(report)) terminalFailureCodes.add(code);
        const rows = Array.isArray(report.items) ? report.items as Record<string, unknown>[] : [];
        const batchState = String(report.state ?? "");
        const byId = new Map(batchItems.map((item) => [item.id, item]));
        for (const row of rows) {
          const itemId = String(row.itemId ?? "");
          const local = byId.get(itemId);
          if (!local) continue;
          const rowState = String(row.state ?? "");
          const normalized = !["RUNNING", "STARTING"].includes(batchState) && ["RUNNING", "STARTING"].includes(rowState)
            ? { ...row, state: "PARTIAL_FAILURE", reviewRequired: true }
            : row;
          if (normalized !== row) inconsistentTerminalRows += 1;
          const result = await api({ action: "resendReport", itemId, runId, report: normalized });
          updateFromApi(result, local);
        }
      };

      const markBatchMissing = async (batchItems: Item[]) => {
        for (const item of batchItems) {
          if (!item.transmission) continue;
          const report = {
            token: item.transmission.token,
            fingerprint: item.transmission.fingerprint,
            goodsKey: item.goodsKey,
            itemId: item.id,
            batchId: item.transmission.batchId,
            state: "MISSING",
            priceOnly: false,
            priceAndOption: false,
            saleStatusActivated: false,
            saleStatusRestored: false,
            saleStatusRolledBack: false,
          };
          const result = await api({ action: "resendReport", itemId: item.id, runId, report });
          updateFromApi(result, item);
          historyMissingSkipped += 1;
        }
      };

      const runBatch = async (batchId: string, batchItems: Item[], startNew: boolean) => {
        const pending = new Map(batchItems.map(item => [item.id, item]));
        let reply = startNew
          ? await turn!.price("BATCH_START", {
              month,
              runId,
              batchId,
              newClaim: true,
              items: batchItems.map((item) => ({
                itemId: item.id,
                token: item.transmission?.token,
                fingerprint: item.transmission?.fingerprint,
                goodsKey: item.goodsKey,
              })),
            }, 65000)
          : await turn!.price("BATCH_STATUS", { batchId }, 10000);

        for (let polls = 0; active() && polls < 1200; polls += 1) {
          const report = reply.report;
          if (!report) throw new Error("MONTHLY_PRICE_EXTENSION_REPORT_REQUIRED");
          if (report.state === "MISSING") {
            await markBatchMissing([...pending.values()]);
            return;
          }
          if (report.state !== "RUNNING" && report.state !== "STARTING") {
            await applyTerminalBatchReport(report, [...pending.values()]);
            return;
          }
          // Save each completed purchase product while the next popup is running.
          for (const row of Array.isArray(report.items) ? report.items : []) {
            const local = pending.get(row.itemId);
            if (local?.transmission?.completionBasis !== "SHOPLING_SUBMIT" || row.state !== "SUCCEEDED") continue;
            const saved = await api({ action: "resendReport", itemId: local.id, runId, report: row });
            if (updateFromApi(saved, local).state === "TRANSMITTED") {
              pending.delete(local.id);
              polls = 0;
            }
          }
          const phase = String(report.phase ?? "");
          const activeWindows = Number(report.activeWindows ?? 0);
          const total = Number(report.itemCount ?? batchItems.length);
          const phaseText = phase === "PRICE" ? "판매가" : phase === "OPTION" ? "옵션" : phase === "STATUS_SELLING" ? "품절→판매중" : phase === "STATUS_SOLD_OUT" ? "상태 복구" : "마켓 수정전송";
          setProgress(draftId ? `샵플링 송신 완료 ${total - pending.size}/${total}상품 · ${phaseText} 단계` : `마켓 일괄전송 ${total}개 · ${phaseText} 단계 · 작업창 ${activeWindows}개 병렬 · 판매가 전체 완료 후 옵션 진행`);
          await new Promise((resolve) => setTimeout(resolve, 2000));
          if (!active()) return;
          reply = await turn!.price("BATCH_STATUS", { batchId }, 10000);
        }
        throw new Error("MONTHLY_PRICE_BATCH_STATUS_TIMEOUT");
      };

      if (active() && newBatchItems.length) {
        setProgress(draftId ? `샵플링 가격·옵션 송신 준비 · ${newBatchItems.length}상품 · 상품별 순차 전송` : `마켓 수정전송 준비 · ${newBatchItems.length}개 GOODSKEY · 200개 단위 · 최대 4개 창 병렬`);
        await runBatch(newBatchId, newBatchItems, true);
      }

      if (active() && existingBatchIds.size) {
        const refreshed = await refreshRun(runId);
        for (const batchId of existingBatchIds) {
          if (!active()) break;
          const batchItems = refreshed.items.filter((item) => item.state === "RESENDING" && item.transmission?.batchId === batchId && !deferredMarketResult(item));
          if (batchItems.length) await runBatch(batchId, batchItems, false);
        }
      }

      // Backward compatibility for old single-item transmissions created before v0.5.4.
      for (let item of legacyResending) {
        if (!active() || !item.transmission) break;
        const transmission = item.transmission;
        try {
          let reply = await turn!.price("START", {
            month, runId, itemId: item.id, token: transmission.token,
            fingerprint: transmission.fingerprint, newClaim: false,
          });
          for (let polls = 0; active() && polls < 1000; polls += 1) {
            const report = reply.report;
            if (!report) throw new Error("MONTHLY_PRICE_EXTENSION_REPORT_REQUIRED");
            if (report.state !== "RUNNING" && report.state !== "STARTING") {
              const result = await api({ action: "resendReport", itemId: item.id, runId, report });
              item = updateFromApi(result, item);
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 2000));
            if (!active()) break;
            reply = await turn!.price("STATUS", {
              token: transmission.token, fingerprint: transmission.fingerprint, goodsKey: item.goodsKey,
            });
          }
        } catch (itemError) {
          const code = itemError instanceof Error ? itemError.message : "MONTHLY_PRICE_ITEM_FAILED";
          if (code === "MONTHLY_PRICE_TRANSMISSION_HISTORY_MISSING") {
            await markBatchMissing([item]);
            continue;
          }
          throw itemError;
        }
      }

      if (active()) {
        data = await refreshRun(runId);
        if (!active()) return;
        if (terminalFailureCodes.size) setError([...terminalFailureCodes].join(", "));
        const transmitted = data.items.filter(item => item.state === "TRANSMITTED").length;
        if (interruptedAt) {
          setProgress(`가격조정 중단 · ${interruptedAt}`);
        } else if (waitingForOnSale) {
          setProgress(`판매중 확인 대기 ${waitingForOnSale}상품 · 차시 누적 전송 종료 ${transmitted}상품. 해당 B코드의 판매중 전송 접수와 샵플링 판매 상태를 확인해 주세요.`);
        } else setProgress(historyMissingSkipped
          ? `자동 처리 종료 · 이전 전송기록 없음 ${historyMissingSkipped}건은 재전송하지 않고 보류 · 나머지 상품 처리 완료`
          : inconsistentTerminalRows
            ? `자동 처리 종료 · 배치 전체와 개별 결과가 다른 ${inconsistentTerminalRows}건은 완료 처리하지 않고 실제 마켓가격 확인 대상으로 보류`
          : `가격조정 결과 · 차시 누적 전송 종료 ${transmitted}상품 · 전송결과 확인 ${data.items.filter(deferredMarketResult).length}상품`);
      }
      if (batch && interruption) throw interruption;
      return !interruptedAt && active();
    } catch (cause) {
      if (generation.current === current) setError(cause instanceof Error ? cause.message : "MONTHLY_PRICE_FAILED");
      if (batch) throw cause;
    } finally {
      await turn?.close().catch(() => setProgress("샵플링 대기열 종료 기록을 다시 확인합니다."));
      if (generation.current === current) { running.current = false; setBusy(false); }
    }
  }
  async function runReceiptCycle(resume = false) {
    if (!draftId || !receiptRows?.length || coordinator.current || running.current || stockBusy) return;
    const scope = (rows: ReceiptOnSaleRow[]) => JSON.stringify(rows.map(row =>
      [row.barcode, row.receiptId, row.quantity]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    const chosen = scope(receiptRows);
    let intent = "";
    const abort = new AbortController();
    coordinator.current = abort;
    setCoordinating(true);
    try {
      await navigator.locks.request(autoKey, { ifAvailable: true }, async lock => {
        if (!lock) { setProgress("다른 업무센터 탭에서 이번 차시를 처리 중입니다."); return; }
        let data = await refreshRun(snapshot.run?.id);
        if (!data.run && !resume) data = await api({ action: "start" }) as Snapshot;
        if (!data.run || abort.signal.aborted) return;
        setSnapshot(data);
        const runId = data.run.id;
        intent = JSON.stringify({ runId, scope: chosen });
        if (resume && localStorage.getItem(autoKey) !== intent) return;
        let rows = await readInboundOnSale(draftId);
        if (scope(rows) !== chosen) throw new Error("확정 입고 목록이 변경됐습니다. 현재 차시의 B코드를 다시 확인해 주세요.");
        localStorage.setItem(autoKey, intent);
        await bridgeReady();
        const accepted = () => new Set(rows.filter(row => row.state === "ACCEPTED").map(row => row.barcode));
        // Reconcile already claimed transmissions before issuing any new claim.
        if (data.items.some(item => item.state === "RESENDING" && !deferredMarketResult(item))) {
          if (abort.signal.aborted || !await applyChanges(true, { data, accepted: accepted(), existingOnly: true })) return;
        }
        if (abort.signal.aborted) return;
        if (rows.some(row => row.canRecheck)) await reviewInboundOnSale(draftId, rows, abort.signal);
        const stock = await runInboundReceiptOnSaleSync(draftId, setProgress, receiptRows.map(row => row.barcode), abort.signal, setReceiptRows);
        rows = stock.rows;
        if (abort.signal.aborted) return;
        setReceiptRows(rows);
        while (rows.some(row => row.state === "STARTED") && !abort.signal.aborted) {
          setProgress(stock.message);
          if (rows.some(row => row.state === "STARTED" && row.canHold)) {
            setProgress("원래 판매중 송신의 접수를 확인할 수 없습니다. B코드별 진행 내역을 확인하세요.");
            return;
          }
          await new Promise(resolve => window.setTimeout(resolve, 10000));
          if (abort.signal.aborted) return;
          rows = await readInboundOnSale(draftId);
          setReceiptRows(rows);
          if (!rows.some(row => row.state === "STARTED") && rows.some(row => row.canStart)) {
            rows = (await runInboundReceiptOnSaleSync(draftId, setProgress, receiptRows.map(row => row.barcode), abort.signal, setReceiptRows)).rows;
          }
        }
        if (abort.signal.aborted) return;
        if (scope(rows) !== chosen) throw new Error("판매중 전송 중 확정 입고 목록이 변경됐습니다.");
        data = await api({ action: "resumePreflight", runId }) as Snapshot;
        if (abort.signal.aborted) return;
        if (!await applyChanges(true, { data, accepted: accepted(), existingOnly: false })) return;
        if (abort.signal.aborted) return;
        const final = await refreshRun(runId);
        const counts = receiptPriceCoverage(rows, final.items);
        const done = counts.filter(row => row.complete).length;
        setProgress("실입고 B코드 " + done + "/" + counts.length + "개 송신 완료" +
          (done < counts.length ? " · 남은 사유는 B코드별 진행 내역에서 확인하세요." : ""));
        localStorage.removeItem(autoKey);
        recoveryAttempts.current = 0;
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "입고 전송 연결 확인 필요";
      if (!abort.signal.aborted && /fetch|network|timeout|timed out|BUSY|연결을 확인|업무센터의 응답이 지연/i.test(message) && recoveryAttempts.current < 3) {
        const attempt = ++recoveryAttempts.current;
        setProgress("연결을 다시 확인한 뒤 저장된 단계부터 이어갑니다 (" + attempt + "/3).");
        window.setTimeout(() => {
          if (!abort.signal.aborted && intent && localStorage.getItem(autoKey) === intent) void resumeCycle.current(true);
        }, 5000 * attempt);
      } else if (!abort.signal.aborted) setError(message);
    } finally {
      if (coordinator.current === abort) { coordinator.current = null; setCoordinating(false); }
    }
  }
  const resumeCycle = useRef(runReceiptCycle);
  const recoveryAttempts = useRef(0);
  useEffect(() => { resumeCycle.current = runReceiptCycle; });
  const receiptRunId = snapshot.run?.id;
  const hasReceiptRows = Boolean(receiptRows?.length);
  useEffect(() => {
    if (!draftId || !ready || !receiptRunId || !hasReceiptRows || !localStorage.getItem(autoKey)) return;
    void resumeCycle.current(true);
  }, [autoKey, draftId, ready, receiptRunId, hasReceiptRows]);

  async function reviewLegacyTransmissions() {
    if (running.current) return;
    running.current = true; setBusy(true); setError(""); setProgress("");
    const current = generation.current;
    const active = () => running.current && generation.current === current;
    let turn: ShoplingTurn | undefined;
    try {
      turn = await acquireShoplingTurn("price", "price:" + (draftId || month), "가격 송신 재확인", setProgress, active);
      if (!active()) return;
      await bridgeReady();
      if (!active()) return;
      let data = await refreshRun(snapshot.run?.id);
      if (!data.run) throw new Error("MONTHLY_PRICE_RUN_REQUIRED");
      const runId = data.run.id;
      const targets = data.items.filter((item) =>
        item.state === "RESENDING" &&
        item.errorCode === "MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED" &&
        item.transmission &&
        (
          !item.transmission.batchId ||
          ["BATCH_HISTORY_MISSING", "BATCH_TERMINAL_REVIEW_REQUIRED"].includes(String(item.transmission.result ?? ""))
        )
      );
      if (!targets.length) {
        setProgress("과거 전송결과 확인 대상이 없습니다.");
        return;
      }

      const batchId = crypto.randomUUID();
      const retryItems: Item[] = [];
      const batchReports = new Map<string, Record<string, unknown>[]>();
      let recovered = 0;
      let matched = 0;
      let readFailed = 0;
      let lastReadError = "";
      const terminalFailureCodes = new Set<string>();

      for (let index = 0; active() && index < targets.length; index += 1) {
        const initial = targets[index];
        setProgress(`과거 전송결과 확인 ${index + 1}/${targets.length} · ${initial.candidate.productName} · 실제 등록 쇼핑몰 판매가 조회`);
        try {
          if (initial.transmission?.completionBasis === "SHOPLING_SUBMIT") {
            const originalBatchId = initial.transmission.batchId;
            if (!originalBatchId) continue;
            setProgress(`송신 기록 확인 ${index + 1}/${targets.length} · ${initial.candidate.productName}`);
            if (!batchReports.has(originalBatchId)) {
              const { report } = await turn!.price("BATCH_STATUS", { batchId: originalBatchId }, 10000);
              const rows = report?.batchId === originalBatchId && report.state === "PARTIAL_FAILURE" && Array.isArray(report.items) ? report.items : [];
              batchReports.set(originalBatchId, rows);
            }
            const row = batchReports.get(originalBatchId)?.find(entry => entry.itemId === initial.id);
            if (!active() || (row?.stoppedBeforeSearch !== true && row?.closedBeforePriceSubmit !== true)) continue;
            const result = await api({ action: "reviewLegacyTransmission", itemId: initial.id, runId, nextBatchId: batchId, preSearchReport: row });
            if (result.item?.state === "VERIFIED") {
              recovered += 1;
              if (active()) update({ ...initial, ...result.item });
            }
            continue;
          }
          const observation = (await turn!.price("MARKET_READ", { goodsKey: initial.goodsKey }, 65000)).observation;
          if (!active()) break;
          const result = await api({
            action: "reviewLegacyTransmission",
            itemId: initial.id,
            runId,
            nextBatchId: batchId,
            observation,
          });
          const next = { ...initial, ...(result.item ?? {}) } as Item;
          if (generation.current === current) update(next);
          if (next.state === "TRANSMITTED") matched += 1;
          else if (result.item?.requeued === true && next.transmission?.batchId === batchId) retryItems.push(next);
        } catch (itemError) {
          readFailed += 1;
          lastReadError = itemError instanceof Error ? itemError.message : "MONTHLY_PRICE_MARKET_READ_FAILED";
        }
      }

      if (active() && retryItems.length) {
        setProgress(`실제 미반영 ${retryItems.length}개 GOODSKEY만 재전송 · 200 → 20 → 개별 3단계 안전 재시도`);
        let reply = await turn!.price("BATCH_START", {
          month,
          runId,
          batchId,
          newClaim: true,
          items: retryItems.map((item) => ({
            itemId: item.id,
            token: item.transmission?.token,
            fingerprint: item.transmission?.fingerprint,
            goodsKey: item.goodsKey,
          })),
        }, 65000);

        for (let polls = 0; active() && polls < 1200; polls += 1) {
          const report = reply.report;
          if (!report) throw new Error("MONTHLY_PRICE_EXTENSION_REPORT_REQUIRED");
          if (report.state === "MISSING") {
            for (const item of retryItems) {
              if (!item.transmission) continue;
              const missingReport = {
                token: item.transmission.token,
                fingerprint: item.transmission.fingerprint,
                goodsKey: item.goodsKey,
                itemId: item.id,
                batchId,
                state: "MISSING",
                priceOnly: false,
                priceAndOption: false,
                saleStatusActivated: false,
                saleStatusRestored: false,
                saleStatusRolledBack: false,
              };
              const result = await api({ action: "resendReport", itemId: item.id, runId, report: missingReport });
              const next = { ...item, ...(result.item ?? {}) } as Item;
              if (generation.current === current) update(next);
            }
            break;
          }
          if (report.state !== "RUNNING" && report.state !== "STARTING") {
            for (const code of collectFailureCodes(report)) terminalFailureCodes.add(code);
            const rows = Array.isArray(report.items) ? report.items as Record<string, unknown>[] : [];
            const byId = new Map(retryItems.map((item) => [item.id, item]));
            for (const row of rows) {
              const itemId = String(row.itemId ?? "");
              const local = byId.get(itemId);
              if (!local) continue;
              const result = await api({ action: "resendReport", itemId, runId, report: row });
              const next = { ...local, ...(result.item ?? {}) } as Item;
              if (generation.current === current) update(next);
            }
            break;
          }
          const phase = String(report.phase ?? "");
          const activeWindows = Number(report.activeWindows ?? 0);
          const retryingCount = Number(report.retryingCount ?? 0);
          const phaseText = phase === "PRICE" ? "판매가" : phase === "OPTION" ? "옵션" : phase === "STATUS_SELLING" ? "품절→판매중" : phase === "STATUS_SOLD_OUT" ? "상태 복구" : "마켓 수정전송";
          setProgress(`미반영 ${retryItems.length}개 재전송 · ${phaseText} 단계 · 작업창 ${activeWindows}개 · 재시도 작업 ${retryingCount}개`);
          await new Promise((resolve) => setTimeout(resolve, 2000));
          if (!active()) return;
          reply = await turn!.price("BATCH_STATUS", { batchId }, 10000);
        }
      }

      if (active()) {
        data = await refreshRun(runId);
        const remaining = data.items.filter((item) => item.state === "RESENDING" && item.errorCode === "MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED").length;
        const relist = data.items.filter((item) => item.state === "RESENDING" && item.errorCode === "MONTHLY_PRICE_RELIST_REQUIRED").length;
        setError([...terminalFailureCodes, ...(lastReadError ? [lastReadError] : [])].join(", "));
        setProgress(`송신 기록 확인 완료 · 송신 전 중단으로 대기 복구 ${recovered}건 · 이미 정상 ${matched}건 · 실제 미반영 재전송 ${retryItems.length}건 · 확인 보류 ${remaining}건${readFailed ? ` · 조회 실패 ${readFailed}건` : ""} · 재등록 필요 ${relist}건`);
      }
    } catch (cause) {
      if (generation.current === current) setError(cause instanceof Error ? cause.message : "MONTHLY_PRICE_FAILED");
    } finally {
      await turn?.close().catch(() => setProgress("샵플링 대기열 종료 기록을 다시 확인합니다."));
      if (generation.current === current) { running.current = false; setBusy(false); }
    }
  }

  const count = (states: string[]) => snapshot.items.filter((item) => states.includes(item.state)).length;
  const queuedCount = count(["QUEUED"]);
  const preparedCount = count(["PREPARED"]);
  const eligibleCount = snapshot.items.filter(item => item.state === "PREPARED" && canApplyPrice(item)).length;
  const transmissionReviewCount = snapshot.items.filter((item) =>
    item.state === "RESENDING" && item.errorCode === "MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED"
  ).length;
  const relistRequiredCount = snapshot.items.filter((item) =>
    item.state === "RESENDING" && item.errorCode === "MONTHLY_PRICE_RELIST_REQUIRED"
  ).length;
  const retiredLegacyCount = snapshot.items.filter((item) =>
    item.state === "TRANSMITTED" && item.transmission?.result === "LEGACY_RELIST_RETIRED_AFTER_DELETION"
  ).length;
  const terminalBatchRecoveryCount = snapshot.items.filter((item) =>
    item.state === "RESENDING" &&
    item.errorCode === "MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED" &&
    Boolean(item.transmission?.batchId) &&
    !["BATCH_HISTORY_MISSING", "BATCH_TERMINAL_REVIEW_REQUIRED"].includes(String(item.transmission?.result ?? ""))
  ).length;
  const activeExecutionCount = snapshot.items.filter((item) =>
    ["WRITING", "VERIFY_PENDING", "VERIFIED", "UNCERTAIN"].includes(item.state) ||
    (item.state === "RESENDING" && !["MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED", "MONTHLY_PRICE_RELIST_REQUIRED"].includes(item.errorCode ?? ""))
  ).length;
  const retryablePrewriteBlockCount = snapshot.items.filter((item) =>
    item.state === "BLOCKED" &&
    ["MONTHLY_PRICE_GROUP_REQUIRED", "MONTHLY_PRICE_INACTIVE_LISTING", "MONTHLY_PRICE_MALL_CURRENT_PRICE_REQUIRED", "MONTHLY_PRICE_OPTION_BARCODE_CONFLICT"].includes(item.errorCode ?? "") &&
    item.writeIndex === 0 &&
    item.plan === null &&
    item.transmission === null
  ).length;
  // Every explicit continuation of an old run goes through resumePreflight.
  // This also exposes a recovery path when stale GROUP_REQUIRED or
  // INACTIVE_LISTING rows are the only unfinished work.
  const previewOnlyRetry = Boolean(draftId) && retryablePrewriteBlockCount > 0 && activeExecutionCount === 0 && terminalBatchRecoveryCount === 0;
  const existingRunResume = Boolean(snapshot.run) && (activeExecutionCount > 0 || (retryablePrewriteBlockCount > 0 && !previewOnlyRetry) || terminalBatchRecoveryCount > 0);
  const money = (value: number) => `${Math.round(value).toLocaleString("ko-KR")}원`;
  const shortReason = (code: string | null) => {
    if (!code) return "확인 필요";
    if (/GROUP/.test(code)) return "가격그룹 미확인";
    if (/MAPPING|SCOPE|OPTION/.test(code)) return "상품·옵션 연결 확인 필요";
    if (/CONFIRMED_COST|FINAL_COST|RECEIPT|CAPTURED_COST/.test(code)) return "확정 원가 근거 부족";
    if (/UNITS/.test(code)) return "묶음 수량 확인 필요";
    return "자동변경 제외";
  };
  type BCodePreviewRow = {
    key: string;
    barcode: string;
    productName: string;
    before: number | null;
    target: number | null;
    basis: string;
    tone: "change" | "hold" | "blocked";
  };
  const bCodeRows = snapshot.items.flatMap<BCodePreviewRow>((item) => {
    const base = item.plan?.targets.find((row) => row.mallKey === null) ?? null;
    if (base?.options?.length) {
      const candidateByCode = new Map(item.candidate.options.map((option) => [option.barcode, option]));
      return base.options.map((option) => {
        const candidate = candidateByCode.get(option.barcode);
        const changed = option.targetFinalSellPrice !== option.beforeFinalSellPrice;
        const protectedCost = candidate?.protectedCostKrw ?? 0;
        const basis = changed
          ? item.plan?.pricingBasis === "RECEIVED_COST"
            ? `판매 기준원가 ${money(candidate?.currentCostKrw ?? 0)} · ${item.plan.productGroup} · ${option.targetFinalSellPrice < option.beforeFinalSellPrice ? "인하" : "인상"}`
            : `보호원가 ${money(protectedCost)} · ${item.plan?.productGroup ?? item.candidate.productGroup} 기준`
          : option.policyTargetSellPrice < option.beforeFinalSellPrice
            ? `현재가 보호 · 기준가 ${money(option.policyTargetSellPrice)}`
            : "변경 필요 없음";
        return {
          key: `${item.id}:${option.optionId}`,
          barcode: option.barcode,
          productName: candidate?.productName || item.candidate.productName,
          before: option.beforeFinalSellPrice,
          target: option.targetFinalSellPrice,
          basis,
          tone: changed ? "change" : "hold",
        };
      });
    }
    if (item.state === "HELD" && item.fixedPriceCodes?.length) {
      return item.candidate.options.map(option => ({
        key: item.id + ":" + option.optionId,
        barcode: option.barcode, productName: option.productName || item.candidate.productName,
        before: null, target: null, tone: "hold",
        basis: item.fixedPriceCodes?.includes(option.barcode) ? "판매원가 고정" : "같은 상품에 가격 고정 옵션 포함",
      }));
    }
    if (item.state === "BLOCKED") {
      return item.candidate.options.map((option) => ({
        key: `${item.id}:${option.barcode}:blocked`,
        barcode: option.barcode,
        productName: option.productName || item.candidate.productName,
        before: null as number | null,
        target: null as number | null,
        basis: shortReason(item.errorCode),
        tone: "blocked" as const,
      }));
    }
    return [];
  });
  const changedBCodeCount = bCodeRows.filter((row) => row.tone === "change").length;
  const heldBCodeCount = bCodeRows.filter((row) => row.tone === "hold").length;
  const blockedBCodeCount = bCodeRows.filter((row) => row.tone === "blocked").length;
  return <section id="monthly-price" className="rounded-xl border border-cyan-700 bg-slate-900 p-3" data-testid="monthly-price-panel">
    <div className="flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-cyan-400 text-xs font-black text-slate-950">6</span><h3 className="font-black text-white">입고 후 가격조정{children && " · 판매중 전송 · SEO 대량등록"}</h3></div>
    <p className="mt-2 text-xs leading-5 text-slate-300">{month} {draftId ? "선택 차시의 입고상품" : "입고상품"}만 처리합니다. {draftId && (!snapshot.run || snapshot.items.some(i => i.candidate.pricingBasis === "RECEIVED_COST")) ? "판매중 전송 후 판매 기준원가의 2배에 판매 단위와 마켓별 가격 정책을 적용합니다. 기존가보다 높으면 인상하고 낮으면 인하합니다." : "기존 차시의 저장된 가격 정책으로 계산합니다."}</p>
    <FixedSellingCostPanel onSaved={() => refreshRun(snapshot.run?.id)} />
    {draftId && receiptRows && <div className="mt-3 text-xs">
      <details><summary className="cursor-pointer">실입고 B코드별 진행 내역 · 판매중 접수 {receiptRows.filter(row => row.state === "ACCEPTED").length}/{coverage.length}개 · 판매중·가격 완료 {coverage.filter(row => row.complete).length}/{coverage.length}개</summary>
        <ul className="mt-2 max-h-48 overflow-auto">{coverage.map(row => <li key={row.barcode} className="py-1">{row.barcode} · {row.message}</li>)}</ul>
      </details>
      {coverage.some(row => !row.complete) && <button type="button" disabled={busy || stockBusy || coordinating || !ready}
        className="mt-2 rounded bg-cyan-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-40" onClick={() => void runReceiptCycle()}>
        {coordinating ? "실입고 상품 순차 전송 중…" : "실입고 전체 판매중·가격 전송"}</button>}
    </div>}
    <fieldset disabled={coordinating} className="min-w-0">
    {draftId && <ReceiptOnSalePanel draftId={draftId} onBusy={setStockBusy} rows={receiptRows} setRows={setReceiptRows} />}
    {existingRunResume ? (
      <button type="button" onClick={() => void applyChanges(true)} disabled={!ready || busy} className="mt-3 w-full rounded-lg bg-amber-300 px-3 py-3 text-sm font-black text-slate-950 disabled:cursor-not-allowed disabled:opacity-40">
        {busy
          ? "기존 가격조정 이어가는 중…"
          : retryablePrewriteBlockCount > 0
            ? `이전 실행 재확인·이어가기 (${retryablePrewriteBlockCount}건 재평가)`
            : terminalBatchRecoveryCount > 0
              ? `미완료 배치 결과 복구 (${terminalBatchRecoveryCount}건)`
            : "미완료 가격조정 이어가기"}
      </button>
    ) : (
      <>
        <button type="button" onClick={() => void preparePreview()} disabled={!ready || busy || (snapshot.run !== null && queuedCount === 0)} className="mt-3 w-full rounded-lg bg-cyan-300 px-3 py-3 text-sm font-black text-slate-950 disabled:cursor-not-allowed disabled:opacity-40">
          {busy ? "예상 가격 계산 중…" : snapshot.run && queuedCount === 0 ? "예상 변경안 계산 완료" : snapshot.run ? `샵플링 전용 창 열고 예상 가격 계산 계속 (${queuedCount}상품)` : "샵플링 전용 창 열고 예상 가격 확인"}
        </button>
        {previewOnlyRetry && queuedCount === 0 && (
          <button type="button" onClick={() => void preparePreview(true)} disabled={!ready || busy} className="mt-2 rounded border border-slate-500 px-2 py-1 text-xs text-slate-200 disabled:opacity-40">
            보류 상품 예상가 다시 확인 ({retryablePrewriteBlockCount}상품)
          </button>
        )}
        {draftId && preparedCount > eligibleCount && (
          <p className="mt-2 text-xs text-amber-200">{receiptRows === null ? "판매중 접수 내역 확인 필요" : `판매중 전송 접수 대기 · 가격조정 ${preparedCount - eligibleCount}상품`}</p>
        )}
        {eligibleCount > 0 && (
          <button type="button" onClick={() => void applyChanges(false)} disabled={!ready || busy || queuedCount > 0} className="mt-2 w-full rounded-lg bg-emerald-400 px-3 py-3 text-sm font-black text-slate-950 disabled:cursor-not-allowed disabled:opacity-40">
            {busy ? "가격 반영 중…" : `이대로 가격조정 실행 (${eligibleCount}상품)`}
          </button>
        )}
      </>
    )}
    {(transmissionReviewCount > 0 || relistRequiredCount > 0) && <details className="mt-3 text-xs text-slate-300">
      <summary className="cursor-pointer">이전 전송 기록 · {transmissionReviewCount + relistRequiredCount}건</summary>
      {transmissionReviewCount > 0 && <button type="button" onClick={() => void reviewLegacyTransmissions()} disabled={!ready || busy} className="my-2 underline disabled:opacity-40">
        {busy ? "이전 전송 기록 확인 중…" : `이전 전송 기록 확인·이어가기 (${transmissionReviewCount}건)`}
      </button>}
      {relistRequiredCount > 0 && <p>마켓 전송 실패 {relistRequiredCount}건 · 후속 처리 보류</p>}
    </details>}
    {snapshot.items.some(item => item.plan?.targets.some(t => t.mallKey)) && <details className="mt-3 text-xs text-slate-200">
      <summary className="cursor-pointer">샵플링 쇼핑몰별 판매가</summary>
      <div className="mt-2 max-h-80 overflow-auto"><table className="w-full text-left">
        <thead><tr><th>상품 · 샵플링 코드</th><th>쇼핑몰</th><th>조회 당시 판매가</th><th>반영 목표가</th></tr></thead>
        <tbody>{snapshot.items.flatMap(item => (item.plan?.targets ?? []).filter(t => t.mallKey && t.before && t.target).map(t =>
          <tr key={item.id + ":" + t.mallKey}><td>{item.candidate.productName} · {item.goodsKey}</td><td>{mallNames.get(t.mallKey!) ?? t.mallKey}</td><td>{money(t.before.sellPrice)}</td><td>{money(t.target.sellPrice)}</td></tr>))}
        </tbody></table></div>
    </details>}
    {!ready && <p className="mt-2 text-xs text-amber-200">입고확정과 배송대행 실제비용 저장 후 실행할 수 있습니다. 실제 원가 근거는 실행 시 다시 검증합니다.</p>}
    </fieldset>
    {(busy || coordinating) && <button type="button" onClick={() => { coordinator.current?.abort(); localStorage.removeItem(autoKey); running.current = false; setProgress("다음 작업 중지 요청 · 이미 전송한 작업은 결과 확인이 필요합니다."); }} className="mt-2 text-xs underline text-slate-300">이후 작업 중지</button>}
    <div role="status" aria-live="polite" className="mt-3 text-xs leading-5 text-cyan-100">{progress}</div>
    {snapshot.run && <p className="mt-2 text-xs leading-5 text-slate-300">대상 {snapshot.items.length} · 예상변경 준비 {preparedCount} · 대기 {queuedCount} · 샵플링 반영 확인 {count(["VERIFIED", "RESENDING", "TRANSMITTED"])} · 현재가 유지 {count(["HELD"])} · 확인 필요 {count(["BLOCKED", "UNCERTAIN", "WRITING"])} · 전송결과 확인 {transmissionReviewCount} · 재등록 필요 {relistRequiredCount} · 구형 중복 종료 {retiredLegacyCount} · 전송 종료 {count(["TRANSMITTED"])}</p>}
    {bCodeRows.length > 0 && (
      <div className="mt-3 rounded-lg border border-cyan-800 bg-slate-950/70 p-2 text-xs text-slate-200" data-testid="monthly-price-preview">
        <div className="flex flex-wrap items-center gap-2 font-bold">
          <span className="text-cyan-100">B코드별 예상 가격</span>
          <span className="rounded-full bg-emerald-950 px-2 py-0.5 text-emerald-300">변경 {changedBCodeCount}</span>
          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-slate-300">유지 {heldBCodeCount}</span>
          <span className="rounded-full bg-amber-950 px-2 py-0.5 text-amber-300">확인 {blockedBCodeCount}</span>
        </div>
        <p className="mt-1 text-[11px] text-slate-400">현재 최종판매가 → 예상 최종판매가 · 핵심 근거만 표시합니다. 이 단계에서는 실제 가격을 변경하지 않습니다.</p>
        <div className="mt-2 max-h-72 overflow-auto rounded border border-slate-800">
          {bCodeRows.map((row) => (
            <div key={row.key} className="grid grid-cols-[minmax(128px,1.15fr)_minmax(118px,0.9fr)_minmax(0,1.35fr)] items-center gap-2 border-b border-slate-800 px-2.5 py-2 last:border-b-0">
              <div className="min-w-0">
                <b className={row.tone === "blocked" ? "block font-mono text-amber-300" : "block font-mono text-cyan-200"}>{row.barcode}</b>
                <span className="mt-0.5 block truncate text-[11px] text-slate-400" title={row.productName}>{row.productName}</span>
              </div>
              <div className="whitespace-nowrap font-bold">
                {row.before === null || row.target === null ? (
                  <span>{row.tone === "hold" ? "현재가 유지" : "변경 제외"}</span>
                ) : (
                  <>
                    <span className="text-slate-400">{money(row.before)}</span>
                    <span className="mx-1.5 text-slate-500">→</span>
                    <span className={row.target > row.before ? "text-emerald-300" : "text-slate-200"}>{money(row.target)}</span>
                  </>
                )}
              </div>
              <span className={row.tone === "blocked" ? "truncate text-amber-200" : "truncate text-slate-400"} title={row.basis}>{row.basis}</span>
            </div>
          ))}
        </div>
      </div>
    )}
    <p className="mt-2 text-[11px] leading-4 text-slate-400">{draftId ? "판매중 전송 접수 후 저장된 가격을 확인하고, 상품별로 판매가와 옵션의 샵플링 송신 완료를 기록합니다." : "전송창 종료와 각 쇼핑몰의 최종 반영 확인은 다릅니다. 전송 종료 항목은 ‘마켓 확인 대기’로 남습니다."} 창을 닫으면 자동 진행이 멈추며, 다시 클릭하면 저장된 단계부터 확인합니다.</p>
    {error && <div role="alert" className="mt-3 rounded-lg border border-amber-700 bg-amber-950 p-2 text-xs text-amber-100">{describe(error)}<code className="mt-1 block break-all text-[10px]">{error}</code></div>}
    <a href="/api/shopling-a21-price-option-resend/download" className="mt-3 inline-block text-xs text-cyan-200 underline">A21 확장프로그램 {MONTHLY_PRICE_EXTENSION_VERSION} 받기</a>
    {snapshot.run?.warnings?.length ? <details className="mt-2 text-xs text-amber-200"><summary>원가 근거 확인 필요 ({snapshot.run.warnings.length})</summary>{snapshot.run.warnings.map((warning) => <p className="mt-1 break-all" key={warning}>{warning}</p>)}</details> : null}
    {snapshot.items.length > 0 && <details className="mt-3 text-xs"><summary className="cursor-pointer font-bold text-slate-200">상품별 결과·제외 사유</summary><div className="mt-2 max-h-80 space-y-2 overflow-auto">{snapshot.items.map((item) => <div key={item.id} className="rounded border border-slate-700 p-2"><b>{item.goodsKey} · {item.candidate.productName}</b><p>{item.transmission?.result === "LEGACY_RELIST_RETIRED_AFTER_DELETION" ? "구형 중복 종료 · Shopling 삭제 확인" : item.transmission?.result === "SHOPLING_PRICE_OPTION_SUBMITTED" ? "샵플링 가격·옵션 송신 완료" : STATE[item.state] || item.state}</p>{item.errorCode && <><p className="text-amber-200">{describe(item.errorCode)}</p><code className="break-all text-[10px] text-slate-400">{item.errorCode}</code></>}{item.errorCode === "MONTHLY_PRICE_RELIST_REQUIRED" && (retireConfirmId === item.id ? <div className="mt-2 rounded border border-amber-600 bg-amber-950/70 p-2 text-amber-100"><p>이 상품은 다시 등록하지 않습니다. Shopling API 조회 0건 또는 삭제상태 Z가 확인될 때만 구형 중복상품으로 종료됩니다.</p><div className="mt-2 flex gap-2"><button type="button" onClick={() => void retireDeletedRelist(item)} disabled={busy} className="rounded bg-amber-300 px-2 py-1 font-black text-slate-950 disabled:opacity-40">삭제 확인 · 재등록 안 함</button><button type="button" onClick={() => setRetireConfirmId("")} disabled={busy} className="rounded border border-slate-500 px-2 py-1 text-slate-200 disabled:opacity-40">취소</button></div></div> : <button type="button" onClick={() => setRetireConfirmId(item.id)} disabled={busy} className="mt-2 rounded border border-amber-500 px-2 py-1 font-bold text-amber-200 disabled:opacity-40">구형 중복 종료 검토</button>)}{item.plan && <p className="text-slate-400">가격 변경 {item.plan.writes.length}행 · 옵션 변경 {item.plan.optionChangeCount}개{item.plan.protectedDecreaseCount > 0 && " · 인하 보호 " + item.plan.protectedDecreaseCount + "행"}</p>}</div>)}</div></details>}
    {children}
  </section>;
}
