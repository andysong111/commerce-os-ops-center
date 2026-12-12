"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReceiptSeoResult } from "@/lib/receiptSeoPortfolio";
import {
  fetchReceiptSeo,
  prepareReceiptSeo,
  receiptCheckpointRows,
  retryReceiptCheckpoints,
  confirmReceiptWarehouse,
} from "@/lib/receiptSeoClient";

import { advanceReceiptCycle, hasReceiptCycleIntent } from "@/lib/receiptCycleClient";

export function ReceiptSeoPanel({ draftId, month, canRegister }: { draftId: string; month:string; canRegister:boolean }) {
  const [rows, setRows] = useState<ReceiptSeoResult[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  const refresh = useCallback(
    async (start = false) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      try {
        const current = await fetchReceiptSeo(draftId);
        if (!mounted.current) return;
        setRows(current);
        if (start || hasReceiptCycleIntent(draftId)) {
          await advanceReceiptCycle(draftId,month,current,start,()=>mounted.current,s=>{if(mounted.current)setMessage(s);});
          if(mounted.current)setRows(await fetchReceiptSeo(draftId));
        } else setMessage("");
      } catch (e) {
        if (mounted.current)
          setMessage(
            e instanceof Error ? e.message : "입고 SEO 원장 확인 필요",
          );
      } finally {
        running.current = false;
        if (mounted.current) {
          setBusy(false);
          setPending(hasReceiptCycleIntent(draftId));
        }
      }
    },
    [draftId,month],
  );
  useEffect(() => {
    mounted.current = true;
    const check = () => {
      void refresh();
    };
    const timer = window.setTimeout(check, 0);
    window.addEventListener("focus", check);
    window.addEventListener("commerce-receipt-step-changed", check);
    return () => {
      mounted.current = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", check);
      window.removeEventListener("commerce-receipt-step-changed", check);
    };
  }, [refresh]);
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => window.clearInterval(timer);
  }, [pending, refresh]);
  const ready = new Set(
    rows
      .filter((r) => ["NEW", "READY", "RESUME"].includes(r.state))
      .map((r) => r.itemId),
  ).size;
  const prepareRows = rows.filter(r=>r.preparation==="can_prepare");
  const prepCount = Math.min(250,new Set(prepareRows.map(r=>r.runId)).size);
  const warehouse = [...new Map(rows.filter(r=>r.warehouseReview).map(r=>[r.itemId,r])).values()];
  const retries = receiptCheckpointRows(draftId, rows);
  async function prepareOrConfirm(action: "prepare" | "retry" | "confirm", row?:ReceiptSeoResult) {
    if (running.current || (action !== "retry" && hasReceiptCycleIntent(draftId))) return;
    running.current = true;
    setBusy(true);
    setMessage("");
    try {
      let result;
      if (action === "retry") {
        result = await retryReceiptCheckpoints(draftId, retries);
      } else if (row?.warehouseReview) {
        await confirmReceiptWarehouse(draftId,row.itemId,row.warehouseReview.revision);
        result = row.model+" 창고 확인 저장 완료";
      } else {
        result = await prepareReceiptSeo(draftId,prepareRows);
      }
      if (mounted.current) setMessage(result);
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : "준비 결과 확인 필요");
    } finally {
      try {
        const updated = await fetchReceiptSeo(draftId);
        if (mounted.current) setRows(updated);
      } catch {
        if (mounted.current) setMessage(previous=>previous+" · 최신 상태를 보려면 결과 새로고침을 누르세요.");
      }
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const labels = {
    HOLD: "보류",
    NEW: "등록 가능",
    READY: "SEO 준비 완료",
    RESUME: "마켓전송 재개 가능",
    ACTIVE: "처리 중",
    DONE: "등록 확인",
  };
  return (
    <section
      id="receipt-seo"
      aria-label="입고건 SEO 대량등록·물갈이"
      className="mt-4 border-t border-slate-600 pt-3 text-xs text-slate-200"
    >
      <p className="my-2">
        {rows.length
          ? `실입고 B코드 ${rows.length}개 · 이번 차시 그룹 ${rows.length*6}칸 중 물갈이 편입 ${rows.reduce((n,r)=>n+(r.groups?.filter(g=>g.enrolled).length??0),0)}칸 · 등록 가능 상품 ${ready}개 · 보류 B코드 ${rows.filter((r) => r.state === "HOLD").length}개`
          : busy
            ? "입고 원장 확인 중"
            : message
              ? ""
              : "입고확정 후 대상 B코드가 여기에 표시됩니다."}
      </p>
      {retries.length > 0 && <div className="mb-3">
        <p>SEO 자료 준비 중단 · {retries.map(row => row.model + " " + row.checkpointRetry!.name).join(", ")}</p>
        <button type="button" disabled={busy} className="mt-1 rounded bg-cyan-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-40"
          onClick={()=>void prepareOrConfirm("retry")}>중단된 체크포인트 전체 재실행 ({retries.length}상품 · 마켓 송신 없음)</button>
      </div>}
      {!!rows.length && (
        <details className="mb-3">
          <summary className="cursor-pointer">
            B코드별 등록 결과와 물갈이 이력
          </summary>
          <ul className="mt-2 space-y-2">
            {rows.map((r) => (
              <li key={r.barcode}>
                <b>{r.barcode}</b> · 입고 {r.quantity}개 · {labels[r.state]}
                <br />
                {r.reason}
                <br />
                {r.rotation}
                {r.groups?.map(g=><div key={g.profile}>{g.profile} · {g.goodsKey} · {g.enrolled ? "물갈이 편입" : g.sent ? "마켓 번호 확인 중" : "송신 결과 대기"}</div>)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {prepCount > 0 && <div className="mb-3 space-y-1">
        <p>등록 자리를 기다리는 {prepareRows.length}개 B코드의 SEO 상품명을 먼저 준비할 수 있습니다.</p>
        <button type="button" disabled={busy || pending} className="rounded border border-cyan-500 px-3 py-2 disabled:opacity-40"
          onClick={()=>void prepareOrConfirm("prepare")}>새 회차 SEO 자료 먼저 준비 ({prepCount}상품 · 마켓 송신 없음)</button>
      </div>}
      {warehouse.map(row=><details key={row.itemId} className="mb-3">
        <summary>창고 실물 확인 대기 · {row.model}</summary>
        <p>{row.reason}</p><p>{row.warehouseReview!.options.join(" · ")}</p>
        <button type="button" disabled={busy || pending} className="rounded border border-slate-500 px-3 py-2 disabled:opacity-40"
          onClick={()=>void prepareOrConfirm("confirm", row)}>실물·옵션 일치 확인 저장 (송신 없음)</button>
      </details>)}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !canRegister || !rows.length || (!pending && !ready && !rows.some(r=>r.groups?.some(g=>g.sent && !g.enrolled)))}
          className="rounded bg-cyan-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-40"
          onClick={() => void refresh(true)}
        >
          {pending ? "6개 그룹 SEO 신규등록·물갈이 편입 이어가기" : "6개 그룹 SEO 신규등록·물갈이 편입 실행"}
        </button>
        <button
          type="button"
          disabled={busy}
          className="rounded border border-slate-500 px-3 py-2"
          onClick={() => void refresh()}
        >
          결과 새로고침
        </button>
      </div>
      {!!message && (
        <p aria-live="polite" className="mt-2">
          {message}
        </p>
      )}
    </section>
  );
}
