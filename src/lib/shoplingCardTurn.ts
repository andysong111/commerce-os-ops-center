"use client";
import type { CardKind, CardReply, CardTicket } from "./shoplingCardQueue";
import { monthlyPriceBridge } from "./monthlyPriceBridge";
import { waitForShoplingStockIdle } from "./shoplingStockReadyBarrier";

export class ReceiptResultReview extends Error {
  constructor(readonly token: string) {
    super("원래 송신 결과 확인 보류 · 30초마다 같은 결과창을 다시 확인합니다.");
  }
}
export class ShoplingWriteResponseError extends Error {}

type StockProof = { type: "stock"; jobId: string; barcode: string; desiredStatus: string; since: number };
type PriceProof = { type: "batch" | "single" | "serial"; payload: Record<string, unknown> };
type Proof = StockProof | PriceProof;
type Journal = { ticket: CardTicket; proof?: Proof; settleAfter?: number; stockFinished?: boolean };
const prefix = "commerce:shopling-card-turn:";
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const storageKey = (id: string) => prefix + id;
function save(entry: Journal) { localStorage.setItem(storageKey(entry.ticket.id), JSON.stringify(entry)); }
async function request(ticket: CardTicket, action: "take" | "arm" | "leave"): Promise<CardReply> {
  const response = await fetch("/api/shopling-card-queue", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...ticket, action }), cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(response.status < 500 ? "샵플링 대기열 운영자 연결 확인 필요" : "샵플링 대기열 연결 대기");
  return response.json();
}
function matchesStock(event: MessageEvent, p: StockProof) {
  const r = event.data;
  return event.source === window && event.origin === location.origin && r?.type === "COMMERCE_OS_SHOPLING_STOCK_SYNC_RESULT" &&
    r.__commerceOsStockSyncBridgeHF27 === true && r.jobId === p.jobId && r.job?.jobId === p.jobId &&
    r.job?.barcode === p.barcode && r.job.desiredStatus === p.desiredStatus && Number(r.finishedAt) >= p.since &&
    ["SUCCEEDED","FAILED"].includes(r.outcome);
}
function stockReceipt(p: StockProof) {
  return new Promise<boolean>(resolve => {
    const end = (ok: boolean) => { clearTimeout(timer); window.removeEventListener("message", listen); resolve(ok); };
    const listen = (e: MessageEvent) => { if (matchesStock(e, p)) end(true); };
    const timer = window.setTimeout(() => end(false), 1800);
    window.addEventListener("message", listen);
    window.postMessage({ type: "COMMERCE_OS_SHOPLING_STOCK_SYNC_EXTENSION_PING" }, location.origin);
  });
}
async function archivedWorkerEnded(ticket: CardTicket, proof: StockProof) {
  if (ticket.kind !== "receipt" || ticket.key !== proof.jobId || proof.desiredStatus !== "ON_SALE") return false;
  const response = await fetch("/api/shopling-card-queue?inspect=receipt", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...ticket, action: "arm" }), cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) return false;
  const { popup } = await response.json();
  if (!popup || popup.jobId !== proof.jobId || popup.barcode !== proof.barcode || !Number.isFinite(popup.invokedAt) ||
      popup.invokedAt < proof.since) return false;
  if (popup.completed === true) return true;
  if (!Number.isSafeInteger(popup.tabId) || popup.tabId <= 0 || !Number.isSafeInteger(popup.frameId) || popup.frameId < 0) return false;
  const requestId = crypto.randomUUID();
  return new Promise<boolean>(resolve => {
    const end = (value: boolean) => { clearTimeout(timer); window.removeEventListener("message", listen); resolve(value); };
    const listen = (event: MessageEvent) => {
      const r = event.data;
      if (event.source === window && event.origin === location.origin && r?.type === "COMMERCE_OS_ARCHIVED_STOCK_POPUP_STATUS" &&
          r.requestId === requestId && r.popupTabId === popup.tabId && r.popupFrameId === popup.frameId) end(r.ended === true);
    };
    const timer = window.setTimeout(() => end(false), 3500);
    window.addEventListener("message", listen);
    window.postMessage({ type: "COMMERCE_OS_INSPECT_ARCHIVED_STOCK_POPUP", requestId, popupTabId: popup.tabId, popupFrameId: popup.frameId }, location.origin);
  });
}
function terminalPrice(p: PriceProof, report?: Record<string, unknown>) {
  if (p.type==="serial")return report?.state==="DONE" && (report.receipt as {token?:string}|undefined)?.token===p.payload.token;
  if (!report || !["SUCCEEDED","PARTIAL_FAILURE","STOPPED","RELIST_REQUIRED","FAILED"].includes(String(report.state))) return false;
  return p.type === "batch" ? report.batchId === p.payload.batchId :
    report.token === p.payload.token && report.fingerprint === p.payload.fingerprint;
}
async function release(entry: Journal) {
  if (entry.stockFinished) await waitForShoplingStockIdle();
  await request(entry.ticket, "leave");
  localStorage.removeItem(storageKey(entry.ticket.id));
}
export async function correctionReceiptRecorded(draftId: string, month: string, token: unknown) {
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return false;
  const query = new URLSearchParams({draftId, month, receiptToken:token});
  const response = await fetch("/api/china-order-manager/receipt-universe/execute?" + query, {
    cache:"no-store", signal:AbortSignal.timeout(8000),
  });
  return response.ok && (await response.json()).recorded === true;
}
async function reconcile(id: string) {
  if (!localStorage.getItem(storageKey(id))) return;
  return navigator.locks.request(storageKey(id), { ifAvailable: true }, async lock => {
    const raw = localStorage.getItem(storageKey(id));
    if (!lock || !raw) return;
    const entry: Journal = JSON.parse(raw);
    if ((entry.settleAfter ?? 0) > Date.now()) return;
    const p = entry.proof;
    if (p?.type === "stock") {
      if (!await stockReceipt(p) && !await archivedWorkerEnded(entry.ticket, p)) return;
      await waitForShoplingStockIdle();
    } else if (p) {
      const scope = entry.ticket.kind === "receipt" && /^receipt-correction:(.+):(\d{4}-\d{2})$/.exec(entry.ticket.key);
      if (p.type === "serial" && scope && await correctionReceiptRecorded(scope[1], scope[2], p.payload.token).catch(() => false)) {
        await release(entry);
        return true;
      }
      const { report } = await monthlyPriceBridge(p.type === "serial" ? "SERIAL_POLL" : p.type === "batch" ? "BATCH_STATUS" : "STATUS", p.payload, 5000);
      if (entry.ticket.key.startsWith("receipt-correction:") && p.type === "serial" && report?.state === "RESULT_REVIEW")
        throw new ReceiptResultReview(String(p.payload.token));
      if (!terminalPrice(p, report)) return;
    }
    await release(entry);
    return true;
  });
}

export async function acquireShoplingTurn(kind: CardKind, key: string, label: string,
  notice: (message: string) => void, active: () => boolean) {
  const ticket: CardTicket = { kind, key, label, id: crypto.randomUUID(), secret: crypto.randomUUID() };
  const entry: Journal = { ticket };
  let unlock!: () => void;
  let entered!: () => void;
  const held = new Promise<void>(resolve => { unlock = resolve; });
  const enteredPromise = new Promise<void>(resolve => { entered = resolve; });
  // The server serializes browsers. This per-ticket Web Lock proves a closed tab no longer owns its local sender.
  const owner = navigator.locks.request(storageKey(ticket.id), () => { entered(); return held; });
  await Promise.race([enteredPromise, owner]);
  let waited = false;
  let stopListening: (() => void) | undefined;
  let closed = false;
  try {
    save(entry);
    while (active()) {
      let result: CardReply;
      try { result = await request(ticket, "take"); }
      catch (error) {
        if (error instanceof Error && error.message.includes("운영자")) throw error;
        notice("샵플링 대기열 연결을 다시 확인하고 있습니다."); await sleep(3000); continue;
      }
      if (result.state === "active") break;
      if (result.state === "duplicate") {
        waited = true;
        if(kind==="receipt" && key.startsWith("receipt-correction:") && result.blocker && localStorage.getItem(storageKey(result.blocker))){
          if(await reconcile(result.blocker))continue;
          notice("기존 원장 수정 또는 원래 송신창 종료 확인 중");
          await sleep(2000);continue;
        }
        if (result.blocker && await reconcile(result.blocker).catch(() => false)) continue;
        throw new Error("같은 샵플링 요청이 이미 등록되어 있습니다. 기존 요청이 이어집니다.");
      }
      if (result.state !== "waiting") throw new Error("샵플링 대기 순서를 확인하지 못했습니다.");
      waited = true;
      notice(`샵플링 대기열 등록 · 앞선 요청 ${result.position}건 · ${result.ahead} 종료 후 자동 시작`);
      if (result.blocker) await reconcile(result.blocker).catch(() => undefined);
      await sleep(2000);
    }
    if (!active()) throw new Error("샵플링 대기 요청이 중지되었습니다.");
  } catch (error) {
    try { await release(entry); } finally { unlock(); }
    throw error;
  }
  let armed = false;
  // Browser throttling or machine sleep can expire only an unarmed grant.
  const heartbeat = window.setInterval(() => { if (!armed) void request(ticket, "take").catch(() => {}); }, 40_000);
  async function arm() {
    if (armed) return;
    if ((await request(ticket, "arm")).state !== "active") throw new Error("샵플링 전송 차례가 만료되었습니다. 저장된 작업을 확인해 주세요.");
    armed = true;
  }
  return {
    waited,
    correctionTicket: {id:ticket.id, secret:ticket.secret},
    begin: arm,
    async readSavedPrices(goodsKey: string) {
      if (kind !== "preview" || armed || !/^\d+$/.test(goodsKey) || (await request(ticket, "take")).state !== "active")
        throw new Error("샵플링 원장 조회 차례를 확인하세요.");
      // An abandoned read-only ticket may expire normally, including on another machine.
      return monthlyPriceBridge("READ", { goodsKey });
    },
    observeStock(job: { jobId: string; barcode: string; desiredStatus: string }) {
      const p: StockProof = { type: "stock", jobId: job.jobId, barcode: job.barcode, desiredStatus: job.desiredStatus, since: Date.now() };
      if (!armed) throw new Error("샵플링 전송 차례가 확인되지 않았습니다.");
      entry.proof = p; save(entry);
      const listen = (event: MessageEvent) => {
        if (!matchesStock(event, p)) return;
        stopListening?.(); stopListening = undefined;
        if (!localStorage.getItem(storageKey(ticket.id))) return;
        entry.stockFinished = true;
        delete entry.proof; save(entry);
        if (closed) void reconcile(ticket.id).catch(() => undefined);
      };
      window.addEventListener("message", listen);
      stopListening = () => window.removeEventListener("message", listen);
    },
    async parkReceipt() {
      const proof = entry.proof;
      if (proof?.type !== "stock" || !await archivedWorkerEnded(ticket, proof)) return false;
      await waitForShoplingStockIdle();
      stopListening?.(); stopListening = undefined;
      entry.stockFinished = true;
      delete entry.proof; save(entry);
      return true;
    },
    async price(command: string, payload: Record<string, unknown> = {}, timeoutMs?: number) {
      await arm();
      if(command==="SERIAL_POLL"){entry.proof={type:"serial",payload:{token:payload.token}};save(entry);}
      if (command === "BATCH_START" || command === "START") {
        entry.proof = command === "BATCH_START" ? { type: "batch", payload: { batchId: payload.batchId } } :
          { type: "single", payload: { token: payload.token, goodsKey: payload.goodsKey, fingerprint: payload.fingerprint } };
        save(entry);
      }
      const response = await monthlyPriceBridge(command, payload, timeoutMs).catch(error => {
        if (payload.newClaim !== true && error instanceof Error &&
            ["MONTHLY_PRICE_BATCH_HISTORY_MISSING", "MONTHLY_PRICE_TRANSMISSION_HISTORY_MISSING"].includes(error.message)) {
          delete entry.proof; save(entry);
        }
        throw error;
      });
      if ((command === "BATCH_STATUS" || command === "STATUS") && !entry.proof &&
          ["RUNNING","STARTING"].includes(String(response.report?.state))) {
        entry.proof = command === "BATCH_STATUS" ? { type: "batch", payload: { batchId: payload.batchId } } :
          { type: "single", payload: { token: payload.token, goodsKey: payload.goodsKey, fingerprint: payload.fingerprint } };
        save(entry);
      }
      if (entry.proof && entry.proof.type !== "stock" && terminalPrice(entry.proof, response.report)) {
        delete entry.proof; save(entry);
      }
      return response;
    },
    async write<T>(operation: () => Promise<T>, settleMs=90000) {
      // The price API runs for at most 60 s. A lost response is reconciled by its existing item ledger.
      await arm();
      entry.settleAfter = Date.now() + settleMs; save(entry);
      const result = await operation().catch(error => {
        if (error instanceof ShoplingWriteResponseError) { delete entry.settleAfter; save(entry); }
        throw error;
      });
      delete entry.settleAfter; save(entry);
      return result;
    },
    async close() {
      if (closed) return;
      closed = true;
      window.clearInterval(heartbeat);
      try {
        if (!entry.proof && !(entry.settleAfter && entry.settleAfter > Date.now())) await release(entry);
      } finally { unlock(); }
    },
  };
}
export type ShoplingTurn = Awaited<ReturnType<typeof acquireShoplingTurn>>;
