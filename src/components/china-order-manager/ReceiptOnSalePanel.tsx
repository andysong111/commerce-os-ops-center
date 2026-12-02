"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { holdDetachedReceipt, readInboundOnSale, reviewInboundOnSale, runInboundReceiptOnSaleSync, watchReceiptOnSaleRecovery } from "@/lib/inboundReceiptOnSaleSync";
import type { ReceiptOnSaleRow } from "@/lib/receiptOnSaleCore";

const labels = { ACCEPTED: "접수 완료", HELD: "보류", STARTED: "결과 대기", PENDING: "전송 대기" } as const;

export function ReceiptOnSalePanel({ draftId, rows, setRows, onBusy }: {
  draftId: string;
  onBusy?: (busy: boolean) => void;
  rows: ReceiptOnSaleRow[] | null;
  setRows: (rows: ReceiptOnSaleRow[] | null) => void;
}) {
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { onBusy?.(busy); return () => onBusy?.(false); }, [busy, onBusy]);
  const running = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    return () => abort.abort();
  }, [draftId]);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++generation.current;
    try {
      const data = await readInboundOnSale(draftId);
      if (seq === generation.current && !controller.current?.signal.aborted) setRows(data);
    } catch (e) {
      if (seq === generation.current && !controller.current?.signal.aborted) { setRows(null); setNotice(e instanceof Error ? e.message : "전송 원장 조회 실패"); }
    }
  }, [draftId, setRows]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && !running.current) void refresh();
    };
    const timer = window.setTimeout(refresh, 0);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [refresh]);
  useEffect(() => {
    if (!rows || busy) return;
    const off = watchReceiptOnSaleRecovery(draftId, rows, refresh, setNotice);
    const timer = rows.some(r => r.state === "STARTED") ? window.setInterval(refresh, 15000) : undefined;
    return () => { off(); window.clearInterval(timer); };
  }, [draftId, rows, busy, refresh]);
  async function hold(row: ReceiptOnSaleRow) {
    setBusy(true);
    try { await holdDetachedReceipt(draftId, row); }
    catch (e) { setNotice(e instanceof Error ? e.message : "확장 작업 확인 필요"); }
    finally { await refresh(); setBusy(false); }
  }
  async function run() {
    if (running.current) return;
    running.current = true; setBusy(true); generation.current++;
    const signal = controller.current?.signal;
    try {
      const result = await runInboundReceiptOnSaleSync(draftId, message => { if (!signal?.aborted) setNotice(message); }, undefined, signal, setRows);
      if (!signal?.aborted) { setRows(result.rows); setNotice(result.message); }
    } catch (e) {
      if (!signal?.aborted) { await refresh(); setNotice(e instanceof Error ? e.message : "전송 확인 필요"); }
    } finally { running.current = false; setBusy(false); window.dispatchEvent(new Event("commerce-receipt-step-changed")); }
  }
  async function review() {
    if (running.current || !rows) return;
    running.current = true; setBusy(true); setNotice("보류된 상품의 창고 위치와 샵플링 연결을 확인하고 있습니다.");
    try {
      await reviewInboundOnSale(draftId, rows, controller.current?.signal);
      setNotice("연결을 확인한 상품은 전송 대기로 이동했습니다. 남은 사유는 B코드별 결과에서 확인하세요.");
    } catch (e) { setNotice(e instanceof Error ? e.message : "상품 연결 확인 필요"); }
    finally { await refresh(); running.current = false; setBusy(false); }
  }
  return <section aria-label="이번 차시 입고 B코드 판매중 전송" className="mt-4 border-t border-slate-600 pt-3 text-xs text-slate-200">
    <h4 className="text-sm font-bold text-white">입고 B코드 판매중 전송</h4>
    {rows && (rows.length ? <p className="my-2">{(Object.keys(labels) as (keyof typeof labels)[]).map(k => labels[k] + " " + rows.filter(r => r.state === k).length + "건").join(" · ")}</p> : <p className="my-2">이번 차시에 확정된 입고 B코드가 없습니다.</p>)}
    {!!rows?.length && <details className="my-2"><summary className="cursor-pointer">B코드별 결과와 보류 사유</summary>
      <ul className="mt-2 space-y-2">{rows.map(r => <li key={r.jobId}><strong>{r.barcode}</strong> · 입고 {r.quantity}개 · {labels[r.state]}<br/>{r.message}{r.canHold && <button type="button" disabled={busy} className="ml-2 underline" onClick={() => void hold(r)}>접수 미확인으로 보류</button>}</li>)}</ul>
    </details>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className="rounded bg-cyan-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-40" onClick={run}
        disabled={busy || !rows?.some(r => r.canStart) || rows.some(r => r.state === "STARTED")}>판매중 전송 이어가기</button>
      {rows?.some(r => r.canRecheck) && <button type="button" className="rounded border border-slate-500 px-3 py-2" disabled={busy || rows.some(r => r.state === "STARTED")} onClick={review}>보류 상품 연결 재확인 ({rows.filter(r => r.canRecheck).length}건)</button>}
      <button type="button" className="rounded border border-slate-500 px-3 py-2" disabled={busy} onClick={() => { setNotice(""); void refresh(); }}>결과 새로고침</button>
    </div>
    <p aria-live="polite" className="mt-2">{notice || (rows === null ? "입고 전송 원장 조회 중" : "")}</p>
    <a className="text-cyan-200 underline" href="/api/shopling-stock-state-sync/download-hf105">판매중 전송 확장 v0.6.65 받기</a>
  </section>;
}
