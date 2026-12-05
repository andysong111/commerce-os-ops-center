"use client";

import { useEffect, useRef, useState } from "react";
import {
  correctionFilters,
  type CorrectionFilter,
} from "@/lib/receiptUniverseCorrections";
import type { readReceiptCorrections } from "@/lib/receiptUniverseCorrectionStore";
import { ReceiptPreviewPanel } from "./ReceiptPreviewPanel";

type Result = Awaited<ReturnType<typeof readReceiptCorrections>>;
const won = (amount: number | null) =>
  amount === null ? "미확인" : amount.toLocaleString("ko-KR") + "원";
export function ReceiptCorrectionPanel({
  draftId,
  month,
}: {
  draftId: string;
  month: string;
}) {
  const [result, setResult] = useState<Result | null>(null),
    [term, setTerm] = useState(""),
    [query, setQuery] = useState("");
  const [stage, setStage] = useState<CorrectionFilter>("전체"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function show(filter: CorrectionFilter, search: string, page: number) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const q = new URLSearchParams({
        draftId,
        month,
        filter,
        q: search,
        page: String(page),
      });
      const response = await fetch(
        "/api/china-order-manager/receipt-universe/corrections?" + q,
        { cache: "no-store", signal: controller.signal },
      );
      const data = await response.json();
      if (!response.ok)
        throw Error(data.message || "수정 대상표를 불러오지 못했습니다.");
      if (!controller.signal.aborted) {
        setResult(data);
        setStage(filter);
        setQuery(search);
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "수정 대상 조회 실패");
    } finally {
      if (active.current === controller) setBusy(false);
    }
  }
  const btn =
    "rounded border border-slate-500 px-2 py-1 text-xs disabled:opacity-50";
  return (
    <section
      aria-label="입고차시 수정 대상표"
      className="space-y-2 rounded border border-cyan-700 p-3"
    >
      <button
        type="button"
        disabled={busy}
        className={btn}
        onClick={() => void show("전체", "", 0)}
      >
        {busy
          ? "수정 대상표 조회 중…"
          : "저장된 대조로 수정 대상표 보기 (송신 없음)"}
      </button>
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
      {result && (
        <>
          <p>
            마켓 조회 기준{" "}
            {new Date(result.checkedAt).toLocaleString("ko-KR", {
              timeZone: "Asia/Seoul",
            })}{" "}
            · {result.counts["전체"].toLocaleString()}개 연동
          </p>
          <p>
            건수는 마켓 계정의 상품 연동 기준이며 한 연동에 여러 조치가 필요할
            수 있습니다.
          </p>
          <div className="flex flex-wrap gap-1">
            {correctionFilters.map((f) => (
              <button
                type="button"
                className={btn}
                aria-pressed={stage === f}
                disabled={busy}
                key={f}
                onClick={() => void show(f, query, 0)}
              >
                {f} {result.counts[f]}
              </button>
            ))}
          </div>
          <ReceiptPreviewPanel key={draftId + "/" + month + "/" + result.checkedAt} draftId={draftId} month={month} />
          {result.unlinkedCodes.length > 0 && (
            <p className="text-amber-300">
              활성 마켓 연동 연결 확인 · {result.unlinkedCodes.join(", ")}
            </p>
          )}
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void show(stage, term.trim(), 0);
            }}
          >
            <input
              className="min-w-0 flex-1 rounded bg-slate-950 p-2"
              aria-label="수정 대상 검색어"
              placeholder="B코드·상품번호·마켓·계정"
              maxLength={120}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
            <button className={btn} disabled={busy}>
              검색
            </button>
          </form>
          <p role="status">
            {stage} · 검색 결과 {result.total.toLocaleString()}건
          </p>
          <div className="max-h-96 overflow-auto">
            {result.rows.map((r) => (
              <article
                className="space-y-1 border-t border-slate-700 py-2"
                key={r.link.id}
              >
                <p className="font-bold">
                  {r.name} · {r.link.key} · {r.group}
                </p>
                <p>
                  {r.codes.join(", ") || "입고 B코드 확인 필요"} · {r.market}{" "}
                  {r.link.account} · 마켓 {r.link.code || "미확인"}
                </p>
                <p>
                  상품 판매중 {r.parent} · 옵션 {r.options} · 가격 {r.price}
                </p>
                <p>
                  조회 기본가 {won(r.base)} → 정책 기본가{" "}
                  {r.target === null ? "확정 대기" : won(r.target)}
                </p>
                {r.reason && <p className="text-amber-300">{r.reason}</p>}
                {r.details.map((d) => (
                  <p key={d.optionId} className="text-slate-300">
                    {d.barcode} {d.name} ·{" "}
                    {d.available === null
                      ? "옵션 상태 미확인"
                      : d.available
                        ? "구매 가능"
                        : "구매 불가"}{" "}
                    · 구매가 {won(d.current)} · 개당 원가{" "}
                    {d.cost > 0 ? won(d.cost) : "미확인"} · 개당 정책가{" "}
                    {won(d.unitPrice)}
                    {d.units !== null && d.offer !== null && (
                      <>
                        {" "}
                        · {d.units}개 구성 정책가 {won(d.offer)}
                      </>
                    )}
                    {d.targetSurcharge !== null && (
                      <>
                        {" "}
                        · 옵션 추가금 {won(d.surcharge)} →{" "}
                        {won(d.targetSurcharge)}
                      </>
                    )}
                  </p>
                ))}
              </article>
            ))}
          </div>
          {result.total > result.size && (
            <div className="flex items-center gap-2">
              <button
                className={btn}
                disabled={busy || result.page === 0}
                onClick={() => void show(stage, query, result.page - 1)}
              >
                이전
              </button>
              <span>
                {result.page + 1} / {Math.ceil(result.total / result.size)}
              </span>
              <button
                className={btn}
                disabled={
                  busy || (result.page + 1) * result.size >= result.total
                }
                onClick={() => void show(stage, query, result.page + 1)}
              >
                다음
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
