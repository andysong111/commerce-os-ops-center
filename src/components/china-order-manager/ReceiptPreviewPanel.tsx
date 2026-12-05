"use client";

import { useEffect, useRef, useState } from "react";
import {
  compareSavedPrices,
  type PreviewResult,
} from "@/lib/receiptCorrectionPreview";
import type { readCorrectionPreview } from "@/lib/receiptCorrectionPreviewStore";
import { monthlyPriceBridge } from "@/lib/monthlyPriceBridge";
import { acquireShoplingTurn, type ShoplingTurn } from "@/lib/shoplingCardTurn";
import {
  ReceiptCorrectionExecutionPanel,
  type PreviewProof,
} from "./ReceiptCorrectionExecutionPanel";

type Page = Awaited<ReturnType<typeof readCorrectionPreview>>;
const won = (n: number | null) =>
  n === null ? "미확인" : n.toLocaleString("ko-KR") + "원";
const results = ["원장 수정 필요", "원장 일치", "확인 필요"];
export function ReceiptPreviewPanel({
  draftId,
  month,
}: {
  draftId: string;
  month: string;
}) {
  const [rows, setRows] = useState<PreviewResult[]>([]);
  const [summary, setSummary] = useState<{
    total: number;
    pending: number;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  const lastProof = useRef<PreviewProof | undefined>(undefined);
  const [executing, setExecuting] = useState(false);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  async function start() {
    if (active.current) return;
    lastProof.current = undefined;
    const ids: string[] = [];
    const controller = new AbortController();
    active.current = controller;
    const running = () =>
      !controller.signal.aborted && active.current === controller;
    let turn: ShoplingTurn | undefined;
    let bridgeIssue = "";
    let revision = "";
    let count = 0;
    setBusy(true);
    setRows([]);
    setSummary(null);
    setError("");
    setNotice("확정된 정책가와 마켓 연동을 확인하고 있습니다.");
    try {
      for (let page = 0; running(); page++) {
        const q = new URLSearchParams({ draftId, month, page: String(page) });
        if (revision) q.set("revision", revision);
        const res = await fetch(
          "/api/china-order-manager/receipt-universe/preview?" + q,
          { cache: "no-store", signal: controller.signal },
        );
        if (!res.ok)
          throw Error(
            (await res.json().catch(() => ({}))).message ||
              "미리보기 조회 실패",
          );
        const data: Page = await res.json();
        if (!running()) return;
        if (revision && revision !== data.revision)
          throw Error("입고 대조 결과가 변경되었습니다. 다시 조회하세요.");
        revision = data.revision;
        setSummary({ total: data.total, pending: data.pending });
        for (const key of new Set(data.rows.map((r) => r.link.key))) {
          if (!running()) return;
          const items = data.rows.filter((r) => r.link.key === key);
          let observation: unknown;
          let issue = bridgeIssue;
          if (!issue && items.some((r) => !r.stored.reason)) {
            if (!turn) {
              try {
                await monthlyPriceBridge("PING", {}, 3500);
                if (!running()) return;
                turn = await acquireShoplingTurn(
                  "preview",
                  "receipt-preview:" + draftId,
                  "입고 정책가 원장 대조",
                  (msg) => {
                    if (running()) setNotice(msg);
                  },
                  running,
                );
              } catch {
                bridgeIssue = issue =
                  "A21 확장 연결 또는 샵플링 조회 차례를 확인한 후 다시 조회하세요.";
              }
            }
            if (turn && running()) {
              setNotice("샵플링 상품 " + key + "의 쇼핑몰별 저장 가격 조회 중");
              try {
                observation = (await turn.readSavedPrices(key)).observation;
              } catch (e) {
                issue = "쇼핑몰별 판매가 조회 실패";
                if (e instanceof Error && /LOGIN|NOT_CONNECTED/.test(e.message))
                  bridgeIssue = issue =
                    "샵플링 로그인과 A21 확장 연결을 확인한 후 다시 조회하세요.";
              }
            }
          }
          if (!running()) return;
          const checked = items.map((r) =>
            compareSavedPrices(r, observation, r.stored.reason || issue),
          );
          setRows((prev) => [...prev, ...checked]);
          ids.push(
            ...checked.filter((r) => !r.issues.length).map((r) => r.link.id),
          );
          count += checked.length;
        }
        if (turn) {
          await turn.close();
          turn = undefined;
        }
        if (page + 1 >= data.pages) {
          if (count !== data.total)
            throw Error("연동 건수가 일치하지 않아 다시 조회해야 합니다.");
          setNotice("조회 종료");
          lastProof.current = { revision, ids, draftId, month };
          return lastProof.current;
        }
      }
    } catch (e) {
      if (running()) {
        setNotice("조회 중단");
        setError(e instanceof Error ? e.message : "미리보기 조회 실패");
      }
    } finally {
      try {
        if (turn) await turn.close();
      } catch {
        if (running()) setError("샵플링 조회 대기열 해제 상태를 확인하세요.");
      }
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section
      aria-label="샵플링 송신 전 미리보기"
      className="space-y-2 rounded border border-slate-600 p-2"
    >
      <button
        type="button"
        disabled={busy || executing}
        className="rounded bg-cyan-200 px-2 py-1 text-xs text-slate-950 disabled:opacity-60"
        onClick={() => void start()}
      >
        {busy ? "샵플링 원장 대조 중…" : "송신 전 미리보기 (송신 없음)"}
      </button>
      {busy && (
        <button
          type="button"
          className="ml-2 underline"
          onClick={() => {
            active.current?.abort();
            setNotice("조회 중지 · 확인된 결과만 표시");
          }}
        >
          조회 중지
        </button>
      )}
      <p>
        정책 기본가가 확정된 가격·판매상태·옵션 변경 건의 쇼핑몰별 저장 가격과
        판매상태·옵션을 조회합니다.
      </p>
      {notice && (
        <p role="status">
          {notice}
          {summary &&
            ` · ${rows.length}/${summary.total}개 연동 · 정책 기본가 미확정 등 제외 ${summary.pending}건`}
        </p>
      )}
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
      <ReceiptCorrectionExecutionPanel
        key={draftId + ":" + month}
        draftId={draftId}
        month={month}
        previewBusy={busy}
        activity={setExecuting}
        getProof={async () => {
          const previous = lastProof.current;
          return previous?.draftId === draftId && previous.month === month
            ? previous
            : start();
        }}
      />
      {summary && (
        <p>
          마켓 구매가는 위 대조표의 조회 시점 기준입니다. 원장이 일치해도 마켓
          반영 확인이 남을 수 있습니다.
        </p>
      )}
      {summary &&
        results.map((label) => {
          const group = rows.filter((r) => r.result === label);
          return (
            <details key={label}>
              <summary>
                {label} {group.length}건
              </summary>
              <div className="max-h-72 overflow-auto">
                {group.map((r) => (
                  <article
                    className="space-y-1 border-t border-slate-700 py-2"
                    key={r.link.id}
                  >
                    <p>
                      {r.name} · {r.link.key} · {r.group}
                    </p>
                    <p>
                      {r.market} {r.link.account} · 마켓 상품 {r.link.code}
                    </p>
                    <p>
                      마켓 조회 기본가 {won(r.base)} · 샵플링 저장가{" "}
                      {won(r.saved)} → 정책가 {won(r.target)}
                    </p>
                    <p>
                      저장 소비자가 {won(r.consumer)} → 목표 {won(r.target * 2)}{" "}
                      · 원장 상태 {r.stored.parent}
                    </p>
                    {!!r.changes.length && (
                      <p>수정 항목 · {r.changes.join(", ")}</p>
                    )}
                    {r.stored.options
                      .filter(
                        (o) =>
                          o.state !== "판매중" ||
                          o.saved === null ||
                          o.target === null ||
                          o.saved !== o.target,
                      )
                      .map((o) => (
                        <p key={o.id}>
                          {o.code} {o.name} · {o.state} · 옵션 추가금{" "}
                          {won(o.saved)} → {won(o.target)}
                        </p>
                      ))}
                    {r.issues.map((i) => (
                      <p key={i} className="text-amber-300">
                        {i}
                      </p>
                    ))}
                  </article>
                ))}
              </div>
            </details>
          );
        })}
    </section>
  );
}
