"use client";
import { acquireShoplingTurn, ReceiptResultReview, type ShoplingTurn } from "./shoplingCardTurn";
import { monthlyPriceBridge } from "./monthlyPriceBridge";
import { MONTHLY_PRICE_EXTENSION_VERSION } from "./monthlyPriceContract";
import type { CorrectionView } from "./receiptCorrectionExecutionStore";

const endpoint = "/api/china-order-manager/receipt-universe/execute";
import type { RecoveryMode } from "./receiptSharedPolicy";
type Context = { draftId: string; month: string; mode?: RecoveryMode; auditId?:string };
export type PreviewProof = Context & { revision: string; ids: string[]; range?: "cycle"|"waiting"|"ledger" };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function request(
  url: string,
  options: RequestInit,
): Promise<CorrectionView | null> {
  const r = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(135000),
    ...options,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data || !Object.hasOwn(data, "job"))
    throw Error(data?.message || "원장 수정 실행 기록을 읽을 수 없습니다.");
  return data.job;
}
export function readCorrectionJob(ctx: Context) {
  return request(endpoint + "?" + new URLSearchParams(ctx), {});
}
export async function readSharedRecoveryPlan(draftId: string, month: string, mode: RecoveryMode = "held") {
  const res = await fetch(endpoint + "?" + new URLSearchParams({ draftId, month, mode, plan: "1" }), {
    cache: "no-store", signal: AbortSignal.timeout(135000),
  });
  const data = await res.json();
  if (!res.ok || !Array.isArray(data.ids) || !Array.isArray(data.held)) throw Error(data.message || "보류 계정 대조 실패");
  return data as PreviewProof & { held: { key: string; reason: string }[] };
}
const stageNames = {
  parent: "상품 판매중",
  options: "입고 옵션",
  price: "쇼핑몰별 판매가",
};
export async function waitForCorrectionLogin(active: () => boolean) {
  if (!active()) return false;
  await monthlyPriceBridge("LOGIN_OPEN", { expired: true }, 15000);
  while (active()) {
    const { loginState } = await monthlyPriceBridge("LOGIN_STATUS", {}, 10000);
    if (loginState === "READY") return active();
    if (loginState === "CLOSED") throw Error("샵플링 로그인 창이 닫혔습니다. 기존 단계에서 이어갈 수 있습니다.");
    if (loginState !== "WAITING") throw Error("샵플링 로그인 상태 확인이 필요합니다.");
    await sleep(5000);
  }
  return false;
}
export async function runCorrection(
  ctx: Context,
  io: {
    active: () => boolean;
    notice: (s: string) => void;
    progress: (j: CorrectionView) => void;
    proof: () => Promise<PreviewProof | undefined>;
    resumeId?: string;
    verifyOnly?: boolean;
  },
) {
  let job = await readCorrectionJob(ctx);
  if (io.resumeId && io.resumeId !== job?.id) return;
  const checking = io.verifyOnly === true;
  if (job) io.progress(job);
  if (!checking && job?.done) return;
  if (!checking) {
    const bridge = await monthlyPriceBridge("PING", {}, 5000);
    if (bridge.version !== MONTHLY_PRICE_EXTENSION_VERSION && bridge.version !== "0.5.32" && bridge.version !== "0.5.31" && !(ctx.mode !== "silverMinimum" && bridge.version === "0.5.30"))
      throw Error("A21 확장 버전을 확인하고 OPS를 새로고침하세요.");
  }
  const proof = !job && !checking ? await io.proof() : undefined;
  if (
    !job &&
    (!proof?.ids.length ||
      proof.month !== ctx.month ||
      proof.draftId !== ctx.draftId)
  )
    throw Error("미리보기에서 실행할 마켓 연동을 확인하세요.");
  let owner = localStorage.getItem("receipt-serial-browser-v1");
  if (!owner) {
    owner = crypto.randomUUID();
    localStorage.setItem("receipt-serial-browser-v1", owner);
  }
  function active() {
    if (!io.active()) throw Error("저장된 단계에서 이어갈 수 있습니다.");
  }
  const send = async (turn: ShoplingTurn, body: Record<string, unknown>) => {
    active();
    const next = await request(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...ctx,
        ...body,
        ticket: turn.correctionTicket,
        version: job?.version,
      }),
    });
    if (!next) throw Error("실행 기록 확인 필요");
    job = next;
    if (io.active()) io.progress(next);
    return next;
  };
  const queueKey = "receipt-correction:" + ctx.draftId + ":" + ctx.month;
  const rechecks = checking
    ? (job?.outcomes
        .filter((o) => o.marketChecked && o.result === "확인 필요")
        .map((o) => o.id) ?? [])
    : [];
  while (io.active() && (checking ? rechecks.length > 0 : !job?.done)) {
    const turn = await acquireShoplingTurn(
      "receipt",
      queueKey,
      "입고 정책가 원장 수정·송신",
      io.notice,
      io.active,
    );
    try {
      active();
      await turn.begin();
      job = await readCorrectionJob(ctx);
      if (checking) {
        if (!job?.done) throw Error("차시 송신 종료 후 확인하세요.");
        await send(turn, { action: "recheck", linkId: rechecks.shift() });
        continue;
      }
      if (!job) {
        if (!proof) throw Error("시작할 미리보기 확인 필요");
        job = await send(turn, {
          action: "start",
          ids: proof.ids,
          ...(proof.range && {range:proof.range}),
          revision: proof.revision,
        });
      }
      if (job.done) {
        io.progress(job);
        return;
      }
      const index = job.index;
      let supplierChecked=false;
      while (io.active() && job && !job.done && job.index === index) {
        const current: CorrectionView = job;
        const label =
          current.index +
          1 +
          "/" +
          current.total +
          " · " +
          current.key +
          " · " +
          current.market +
          " · ";
        if (current.phase === "inspect" || current.phase === "writing") {
          if (current.until && current.until > Date.now()) {
            io.notice(label + "기존 저장 결과 대기");
            await sleep(Math.min(current.until - Date.now(), 10000));
            continue;
          }
          io.notice(label + "원장 재조회 및 필요한 항목 저장");
          if (current.checkLocalSupplier && !supplierChecked && current.phase==="inspect") {
            io.notice(label+"도매꾹 공급사코드 중복확인·원장 대조");
            await turn.write(()=>monthlyPriceBridge("SUPPLIER_EDIT",{
              draftId:ctx.draftId,month:ctx.month,jobId:current.id,linkId:current.idLink,
              expectedKey:current.key,ticket:turn.correctionTicket,
            },180000),195000);
            supplierChecked=true;
            job=await readCorrectionJob(ctx);
            if (!job || job.index!==index) break;
            continue;
          }
          const { observation } = await turn.price("READ", {
            goodsKey: current.key,
          });
          job = await turn.write(
            () => send(turn, { action: "inspect", observation }),
            135000,
          );
        } else if (current.phase === "send" && current.batch) {
          const { stage, token } = current.batch;
          if (!current.owner) {
            io.notice(label + stageNames[stage] + " 송신 전 저장값 확인");
            await turn.price(
              "SERIAL_INIT",
              {
                draftId: "receipt-correction:" + current.id,
                month: ctx.month,
                scope: current.id,
                token,
                owner,
              },
              30000,
            );
            const { observation } = await turn.price("READ", {
              goodsKey: current.key,
            });
            job = await send(turn, {
              action: "permit",
              token,
              owner,
              observation,
            });
            continue;
          }
          if (current.owner !== owner)
            throw Error("원래 송신을 시작한 브라우저에서 이어가세요.");
          io.notice(label + stageNames[stage] + " · 원래 송신창 결과 확인 중");
          active();
          const { report } = await turn.price("SERIAL_POLL", { token }, ctx.mode === "silverMinimum" ? 130000 : 35000);
          if (report?.state === "DONE")
            job = await send(turn, {
              action: "receipt",
              token,
              owner,
              receipt: report.receipt,
            });
          else if (report?.state === "RESULT_REVIEW") throw new ReceiptResultReview(token);
          else await sleep(1800);
        } else if (current.phase === "market") {
          io.notice(label + "실제 마켓 가격·판매상태 대조");
          job = await send(turn, { action: "market" });
        } else throw Error("차시 진행 단계 확인 필요");
      }
    } finally {
      await turn.close();
    }
  }
}
