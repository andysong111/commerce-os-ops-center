"use client";
import { useEffect, useRef, useState } from "react";
import {
  readCorrectionJob,
  runCorrection,
  waitForCorrectionLogin,
  type PreviewProof,
} from "@/lib/receiptCorrectionRunner";
import type { CorrectionView } from "@/lib/receiptCorrectionExecutionStore";
import { correctionReceiptRecorded, ReceiptResultReview } from "@/lib/shoplingCardTurn";
import { monthlyPriceBridge } from "@/lib/monthlyPriceBridge";
export type { PreviewProof } from "@/lib/receiptCorrectionRunner";

export function ReceiptCorrectionExecutionPanel({
  draftId,
  month,
  previewBusy,
  activity,
  getProof,
}: {
  draftId: string;
  month: string;
  previewBusy: boolean;
  activity: (busy: boolean) => void;
  getProof: () => Promise<PreviewProof | undefined>;
}) {
  const [job, setJob] = useState<CorrectionView | null>(null);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [heldToken, setHeldToken] = useState("");
  const running = useRef<AbortController | null>(null);
  const marker = "receipt-correction-run:" + draftId + ":" + month;
  const inputs = useRef({ activity, getProof });
  useEffect(() => {
    inputs.current = { activity, getProof };
  }, [activity, getProof]);
  async function start(resumeId?: string, verifyOnly = false) {
    if (running.current) return;
    const run = new AbortController();
    running.current = run;
    const active = () => !run.signal.aborted && run === running.current;
    setHeldToken("");
    setBusy(true);
    inputs.current.activity(true);
    setNotice("실행 기록 확인 중");
    try {
      let retries = 0;
      while (active()) {
        try {
          await runCorrection(
            { draftId, month },
            {
              active,
              notice: (s) => {
                if (active()) setNotice(s);
              },
              resumeId,
              verifyOnly,
              proof: () => inputs.current.getProof(),
              progress: (j) => {
                if (!active()) return;
                setJob(j);
                if (j.done) sessionStorage.removeItem(marker);
                else sessionStorage.setItem(marker, j.id);
              },
            },
          );
          if (active()) setNotice("실행 기록 확인 완료");
          break;
        } catch (e) {
          const msg =
            e instanceof Error ? e.message : "실행 기록을 확인하세요.";
          if (!active()) return;
          if (msg === "MONTHLY_PRICE_SHOPLING_LOGIN_REQUIRED") {
            setNotice("샵플링 로그인 대기 · 전용 창에서 로그인하면 기존 상품부터 자동으로 이어갑니다.");
            if (await waitForCorrectionLogin(active)) continue;
            break;
          }
          if (e instanceof ReceiptResultReview) {
            setHeldToken(e.token);
            setNotice(e.message);
            break;
          }
          if (
            !/네트워크|Failed to fetch|NetworkError|TimeoutError|시간 초과|다시 확인하세요|실행 기록이 변경/.test(
              msg,
            ) ||
            ++retries > 3
          )
            throw e;
          setNotice("연결 복구 후 기존 기록 확인 중");
          await new Promise((resolve) => setTimeout(resolve, 2000 * retries));
        }
      }
    } catch (e) {
      if (active())
        setNotice(e instanceof Error ? e.message : "실행 상태 확인 필요");
    } finally {
      if (running.current === run) {
        running.current = null;
        setBusy(false);
        inputs.current.activity(false);
      }
    }
  }
  const resume = useRef(start);
  useEffect(() => {
    resume.current = start;
  });
  useEffect(() => {
    let mounted = true;
    readCorrectionJob({ draftId, month })
      .then((existing) => {
        if (!mounted || running.current) return;
        setJob(existing);
        if (
          existing &&
          !existing.done &&
          sessionStorage.getItem(marker) === existing.id
        )
          void resume.current(existing.id);
      })
      .catch(() => {});
    return () => {
      mounted = false;
      running.current?.abort();
      running.current = null;
      inputs.current.activity(false);
    };
  }, [draftId, month, marker]);
  useEffect(() => {
    const jobId = job?.id;
    if (!heldToken || !jobId || job?.done) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function checkOriginal() {
      try {
        if (await correctionReceiptRecorded(draftId, month, heldToken).catch(() => false)) {
          if (!cancelled) void resume.current(jobId);
          return;
        }
        const { report } = await monthlyPriceBridge("SERIAL_RESULT", { token: heldToken }, 15000);
        if (cancelled) return;
        if (report?.state === "DONE" && (report.receipt as { token?: string })?.token === heldToken) {
          void resume.current(jobId);
          return;
        }
      } catch {
        if (!cancelled) setNotice("원래 결과창 연결 확인 필요 · A21 연결이 돌아오면 자동으로 이어갑니다.");
      }
      if (!cancelled) timer = setTimeout(checkOriginal, 30000);
    }
    timer = setTimeout(checkOriginal, 30000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [draftId, month, heldToken, job?.id, job?.done]);
  const confirmed =
    job?.outcomes.filter((o) => o.result === "반영 확인").length ?? 0;
  const refused =
    job?.outcomes.filter((o) => o.result === "마켓 거절").length ?? 0;
  const held = (job?.index ?? 0) - confirmed - refused;
  return (
    <section
      aria-label="확정 정책가 실제 송신"
      className="space-y-1 rounded border border-cyan-700 p-2"
    >
      <button
        type="button"
        className="rounded bg-emerald-300 px-2 py-1 font-bold text-slate-950 disabled:opacity-60"
        disabled={busy || !!heldToken || previewBusy || job?.done}
        onClick={() => void start()}
      >
        {heldToken ? "기존 송신 결과 재확인 중" : busy
          ? "실행 중…"
          : job?.done
            ? "송신 작업 종료"
            : job
              ? "저장된 단계부터 이어가기"
              : "확정 정책가 원장 수정·실제 송신"}
      </button>
      <p>
        확정된 인상·인하 대상의 원장을 다시 읽고 필요한 판매중·옵션·가격 변경을
        실제 마켓에 송신합니다.
      </p>
      {notice && <p role="status">{notice}</p>}
      {job && (
        <>
          <p>
            처리 {job.index}/{job.total}개 연동 · 반영 확인 {confirmed} · 마켓
            거절 {refused} · 확인 필요 {held}
          </p>
          <table className="w-full text-left">
            <thead>
              <tr>
                <th>송신 단계</th>
                <th>결과 수신</th>
                <th>마켓 거절</th>
              </tr>
            </thead>
            <tbody>
              {job.stageResults?.map((r) => (
                <tr key={r.stage}>
                  <td>
                    {
                      {
                        parent: "상품 판매중",
                        options: "입고 옵션",
                        price: "쇼핑몰별 판매가",
                      }[r.stage]
                    }
                  </td>
                  <td>{r.confirmed}</td>
                  <td>{r.rejected}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <details>
            <summary>마켓 계정별 결과</summary>
            <div className="max-h-64 overflow-auto">
              {job.outcomes.map((o) => (
                <p key={o.id}>
                  {o.key} · {o.market} {o.account} · {o.result} · {o.reason} ·
                  원래 결과창 {o.receipts.length}건
                  {o.observed?.base !== undefined && o.target && (
                    <span>
                      {" "}
                      · 조회 기본가 {o.observed.base.toLocaleString("ko-KR")}원
                      / 정책가 {o.target.toLocaleString("ko-KR")}원
                    </span>
                  )}
                </p>
              ))}
            </div>
          </details>
          {job.done &&
            job.outcomes.some(
              (o) => o.marketChecked && o.result === "확인 필요",
            ) && (
              <button
                type="button"
                className="underline"
                disabled={busy}
                onClick={() => void start(undefined, true)}
              >
                미반영 마켓 다시 조회 (송신 없음)
              </button>
            )}
        </>
      )}
    </section>
  );
}
