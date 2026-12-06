"use client";
import { useEffect, useRef, useState } from "react";
import {
  readCorrectionJob,
  readSharedRecoveryPlan,
  runCorrection,
  waitForCorrectionLogin,
  type PreviewProof,
} from "@/lib/receiptCorrectionRunner";
import type { CorrectionView } from "@/lib/receiptCorrectionExecutionStore";
import { correctionReceiptRecorded, ReceiptResultReview } from "@/lib/shoplingCardTurn";
import { ReceiptDomeSplitPanel } from "./ReceiptDomeSplitPanel";
import { ReceiptSupplierEditor } from "./ReceiptSupplierEditor";
import { negativeOptionRefusal, domeRecoveryKind } from "@/lib/receiptDomeRepair";
import { isSilverMinimumReceipt } from "@/lib/receiptSilverMinimum";
import { sharedPolicyHold, type RecoveryMode } from "@/lib/receiptSharedPolicy";
import { monthlyPriceBridge } from "@/lib/monthlyPriceBridge";
export type { PreviewProof } from "@/lib/receiptCorrectionRunner";

export function ReceiptCorrectionExecutionPanel({
  draftId,
  month,
  previewBusy,
  activity,
  getProof,
  recovery, auditId, blockNew, onCompleted,
}: {
  draftId: string;
  month: string;
  previewBusy: boolean;
  recovery?: RecoveryMode;
  auditId?: string;
  blockNew?: boolean;
  onCompleted?: () => void;
  activity: (busy: boolean) => void;
  getProof: () => Promise<PreviewProof | undefined>;
}) {
  const [job, setJob] = useState<CorrectionView | null>(null);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const [editorBusy, setEditorBusy] = useState(false);
  const [heldToken, setHeldToken] = useState("");
  const running = useRef<AbortController | null>(null);
  const marker = "receipt-correction-run:" + draftId + ":" + month + (recovery ? ":" + recovery : "") + (auditId ? ":" + auditId : "");
  const [policySummary, setPolicySummary] = useState("");
  const ctx = () => ({ draftId, month, ...(recovery ? { mode: recovery } : {}), ...(auditId ? {auditId} : {}) });
  const inputs = useRef({ activity, getProof, onCompleted });
  useEffect(() => {
    inputs.current = { activity, getProof, onCompleted };
  }, [activity, getProof, onCompleted]);
  async function start(resumeId?: string, verifyOnly = false) {
    if (running.current) return;
    const run = new AbortController();
    running.current = run;
    const active = () => !run.signal.aborted && run === running.current;
    let finished = false;
    setHeldToken("");
    setBusy(true);
    inputs.current.activity(true);
    setNotice("실행 기록 확인 중");
    try {
      let retries = 0;
      while (active()) {
        try {
          await runCorrection(
            ctx(),
            {
              active,
              notice: (s) => {
                if (active()) setNotice(s);
              },
              resumeId,
              verifyOnly,
              proof: async () => {
                if (!recovery || recovery==="remaining") return inputs.current.getProof();
                const plan = await readSharedRecoveryPlan(draftId, month, recovery);
                if (active()) setPolicySummary(`계정·그룹 대조 결과 · 확정 ${plan.ids.length}건 · 보류 ${plan.held.length}건`);
                if (!plan.ids.length) throw Error("확정된 가격 송신 대상이 없습니다.");
                return plan;
              },
              progress: (j) => {
                if (!active()) return;
                setJob(j);
                if (j.done) { sessionStorage.removeItem(marker); finished = true; }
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
        if (finished) inputs.current.onCompleted?.();
      }
    }
  }
  const resume = useRef(start);
  useEffect(() => {
    resume.current = start;
  });
  useEffect(() => {
    let mounted = true;
    readCorrectionJob({ draftId, month, ...(recovery ? { mode: recovery } : {}), ...(auditId ? {auditId} : {}) })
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
  }, [draftId, month, marker, recovery, auditId]);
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
  const received = job?.outcomes.filter(o => o.result === "샵플링 송신 확인").length ?? 0;
  const held = (job?.index ?? 0) - confirmed - refused - received;
  return (
    <section
      aria-label={recovery === "split" ? "도매꾹 전용 상품 옵션과 가격" : recovery === "supplier" ? "도매꾹 공급사상품코드 복구" : recovery === "silverMinimum" ? "은세척천 최소판매수량 임시 적용" : recovery ? "송신 전 보류 가격 복구" : "확정 정책가 실제 송신"}
      className="space-y-1 rounded border border-cyan-700 p-2"
    >
      <button
        type="button"
        className="rounded bg-emerald-300 px-2 py-1 font-bold text-slate-950 disabled:opacity-60"
        disabled={busy || !!heldToken || previewBusy || job?.done || (!job && blockNew)}
        onClick={() => void start()}
      >
        {heldToken ? "기존 송신 결과 재확인 중" : busy
          ? "실행 중…"
          : job?.done
            ? "송신 작업 종료"
            : job
              ? "저장된 단계부터 이어가기"
              : recovery === "remaining" ? "확정된 잔여 계정만 실제 송신" : recovery === "supplierReadback" ? "수정한 공급사코드 확인·미송신 건 이어가기" : recovery === "splitFloor" ? "거절된 줄자 1m 추가금 0원으로 보정·송신" : recovery === "split" ? "도매꾹 전용 상품 옵션·가격 송신" : recovery === "supplier" ? "도매꾹 공급사상품코드 수정·송신" : recovery === "silverMinimum" ? "은세척천 63개 임시 적용·가격 송신" : recovery === "wholesale4" ? "도매4 확정 가격 수정·송신" : recovery ? "보류 계정 대조 후 확정 가격 수정·송신" : "확정 정책가 원장 수정·실제 송신"}
      </button>
      {recovery === "silverMinimum" && <a className="text-cyan-200 underline" href="/api/shopling-a21-price-option-resend/download">A21 확장 0.5.33 받기</a>}
      {recovery === "supplierReadback" && !job && (
        <button type="button" className="underline" disabled={busy || previewBusy}
          onClick={async () => {
            setBusy(true);
            try {
              const plan = await readSharedRecoveryPlan(draftId, month, recovery);
              setPolicySummary(plan.held.length
                ? "원장 확인 필요 " + plan.held.map(h => h.key + " (" + h.reason + ")").join(", ")
                : "원장 일치 " + plan.ids.length + "건");
            } catch (e) { setNotice(e instanceof Error ? e.message : "원장 조회 실패"); }
            finally { setBusy(false); }
          }}>수정값만 확인 (송신 없음)</button>
      )}
      <p>
        {recovery === "remaining" ? "계정과 현재 가격·옵션을 재조회한 뒤 필요한 변경을 순차 송신합니다." : recovery === "supplierReadback" ? "원래 저장을 보류한 상품의 자사상품코드와 소유 상품을 모두 재조회하고, 필요한 송신만 이어갑니다." : recovery === "splitFloor" ? "전용 코드로 송신한 뒤 옵션 금액을 거절한 계정만 1m 구매가를 기본가까지 인상합니다." : recovery === "split" ? "전용 코드와 기존 도매꾹 상품번호를 다시 확인한 뒤 옵션과 가격을 송신하고 실제 구매가를 대조합니다." : recovery === "supplier" ? "송신 전 점검 또는 마켓 거절 기록을 원장과 대조하고 자사상품코드 끝의 괄호를 바꿉니다. 기존 도매꾹 상품번호로 필요한 옵션·가격을 송신하고 구매가를 확인합니다." : recovery === "silverMinimum" ? "샵플링 기본설정을 50개에서 63개로 올려 은세척천 1건을 송신한 뒤 50개로 복원합니다." : recovery === "wholesale4" ? "도매5 삭제 예정 계정을 제외하고 도매4 계정의 가격을 대조합니다." : recovery ? "송신 전 보류된 연동의 가격을 다시 대조합니다. 확정분은 현재 판매 중인 상품번호로 송신하고 실제 구매가를 확인합니다." :
          "정책가가 확정된 대상의 원장을 다시 읽고 필요한 판매중·옵션·가격 변경을 실제 마켓에 송신합니다."}
      </p>
      {policySummary && <p>{policySummary}</p>}
      {notice && <p role="status">{notice}</p>}
      {job && (
        <>
          <p>
            처리 {job.index}/{job.total}개 연동 · 반영 확인 {confirmed} · 마켓
            거절 {refused} · 확인 필요 {held}{received > 0 && ` · 샵플링 송신·수량 복원 확인 ${received}`}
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
                  {o.key} · {o.market} {o.account} · {o.result} · {o.reason}{o.writeNote && ` · ${o.writeNote}`} ·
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
          {recovery === "supplier" && job.done && !!job.supplierReview?.length && (
            <div className="space-y-2 border-t border-slate-600 pt-2">
              <ReceiptSupplierEditor draftId={draftId} month={month} jobId={job.id} items={job.supplierReview}
                disabled={busy || previewBusy} activity={value => {setEditorBusy(value); activity(value);}} />
              <ReceiptCorrectionExecutionPanel draftId={draftId} month={month} previewBusy={editorBusy || busy || previewBusy}
                activity={activity} getProof={getProof} recovery="supplierReadback" />
            </div>
          )}
          {!recovery && job.done && job.outcomes.some(o => domeRecoveryKind(o) === "supplier") && (
            <ReceiptCorrectionExecutionPanel draftId={draftId} month={month} previewBusy={busy || previewBusy}
              activity={activity} getProof={getProof} recovery="supplier" />
          )}
          {recovery==="split" && job.done && job.outcomes.some(negativeOptionRefusal) && (
            <ReceiptCorrectionExecutionPanel draftId={draftId} month={month} previewBusy={busy || previewBusy}
              activity={activity} getProof={getProof} recovery="splitFloor" />
          )}
          {!recovery && job.done && job.outcomes.some(o => domeRecoveryKind(o) === "split") && (
            <ReceiptDomeSplitPanel key={draftId+":"+month} draftId={draftId} month={month} disabled={busy || previewBusy}>
              <ReceiptCorrectionExecutionPanel draftId={draftId} month={month} previewBusy={busy || previewBusy}
                 activity={activity} getProof={getProof} recovery="split" />
            </ReceiptDomeSplitPanel>
          )}
          {!recovery && job.done && job.outcomes.some(isSilverMinimumReceipt) && (
            <ReceiptCorrectionExecutionPanel draftId={draftId} month={month} previewBusy={busy || previewBusy}
              activity={activity} getProof={getProof} recovery="silverMinimum" />
          )}
          {recovery === "held" && job.done && !job.outcomes.some(o => o.account === "andy80101") && (
            <ReceiptCorrectionExecutionPanel draftId={draftId} month={month} previewBusy={busy || previewBusy}
              activity={activity} getProof={getProof} recovery="wholesale4" />
          )}
          {!recovery && job.done && job.outcomes.some(o => o.result === "확인 필요" && !o.receipts.length && o.reason === sharedPolicyHold) && (
            <ReceiptCorrectionExecutionPanel draftId={draftId} month={month} previewBusy={busy || previewBusy}
              activity={activity} getProof={getProof} recovery="held" />
          )}
        </>
      )}
    </section>
  );
}
