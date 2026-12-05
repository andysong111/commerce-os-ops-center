"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  isPurchaseDraftQuantityUnit,
  maximumPurchaseDraftQuantity,
  purchaseDraftQuantityUnitMessage,
} from "@/lib/purchaseDraftQuantityRounding";
import {
  MANUAL_DRAFT_SEARCH_TERM_LIMIT,
  parseManualDraftSearchTerms,
} from "@/lib/internalChinaManualDraftSearchCore";
import { applyManualDraftBulkQuantity } from "@/lib/internalChinaManualDraftQuantityCore";

export type ManualDraftCandidate = {
  barcode: string;
  modelNo: string;
  productName: string;
  optionName: string;
  bundleUnit: number;
  inDraft: boolean;
  currentDraftQuantity: number;
  otherOpenQuantity: number;
};

type SearchResponse = {
  ok?: boolean;
  message?: string;
  candidates?: ManualDraftCandidate[];
};

export type StagedDraftAddition = ManualDraftCandidate & {
  targetQuantity: number;
};

function quantity(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

export function InternalChinaManualDraftLineAdder({
  draftId,
  optionWarnings = {},
  status,
  stagedAdditions,
  onStagedAdditionsChange,
  stagedDraftQuantities,
  onStagedDraftQuantityChange,
}: {
  draftId: string;
  optionWarnings?: Record<string, string[]>;
  status: "DRAFT" | "ORDERED";
  stagedAdditions: StagedDraftAddition[];
  onStagedAdditionsChange: (rows: StagedDraftAddition[]) => void;
  stagedDraftQuantities: Record<string, number>;
  onStagedDraftQuantityChange: (barcode: string, quantity: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<ManualDraftCandidate[]>([]);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState("");
  const [bulkQuantity, setBulkQuantity] = useState(5);
  const [movingToRecalculate, setMovingToRecalculate] = useState(false);
  const moveTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (moveTimerRef.current !== null) window.clearTimeout(moveTimerRef.current);
    },
    [],
  );

  const stagedByBarcode = new Map(
    stagedAdditions.map((row) => [row.barcode, row] as const),
  );
  const selectableCandidates = candidates.filter((candidate) => !candidate.inDraft);
  const selectedCandidates = selectableCandidates.filter(
    (candidate) => stagedByBarcode.has(candidate.barcode),
  );
  const allSelected =
    selectableCandidates.length > 0 &&
    selectableCandidates.every((candidate) => stagedByBarcode.has(candidate.barcode));
  const selectedTotalQuantity = selectedCandidates.reduce(
    (sum, candidate) =>
      sum + quantity(
        stagedByBarcode.get(candidate.barcode)?.targetQuantity ?? candidate.bundleUnit,
      ),
    0,
  );

  async function search(event?: FormEvent) {
    event?.preventDefault();
    const trimmed = query.trim();
    const terms = parseManualDraftSearchTerms(trimmed);
    if (!terms.length) {
      setNotice("검색어를 2글자 이상 입력하세요. 여러 개는 콤마로 구분할 수 있습니다.");
      return;
    }
    setSearching(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/china-order-manager/drafts/${encodeURIComponent(draftId)}/manual-lines?q=${encodeURIComponent(trimmed)}`,
        {
          method: "GET",
          headers: { accept: "application/json" },
          credentials: "same-origin",
          cache: "no-store",
        },
      );
      const body = (await response.json().catch(() => ({}))) as SearchResponse;
      if (!response.ok || !body.ok) {
        throw new Error(body.message || "추가할 상품 검색에 실패했습니다.");
      }
      const next = body.candidates ?? [];
      setCandidates(next);
      setQuantities((current) => {
        const output = { ...current };
        for (const candidate of next) {
          if (!output[candidate.barcode]) {
            output[candidate.barcode] =
              candidate.inDraft
                ? stagedDraftQuantities[candidate.barcode] ?? candidate.currentDraftQuantity
                : stagedByBarcode.get(candidate.barcode)?.targetQuantity ?? candidate.bundleUnit;
          }
        }
        return output;
      });
      setNotice(
        next.length
          ? `${terms.length}개 검색어로 중복 제외 ${next.length}개 B-code를 찾았습니다.`
          : body.message || "조건에 맞는 활성 B-code가 없습니다.",
      );
    } catch (error) {
      setCandidates([]);
      setNotice(
        error instanceof Error
          ? error.message
          : "추가할 상품 검색 요청이 일시적으로 실패했습니다.",
      );
    } finally {
      setSearching(false);
    }
  }

  function toggleAll(checked: boolean) {
    const visible = new Set(selectableCandidates.map((candidate) => candidate.barcode));
    const retained = stagedAdditions.filter((row) => !visible.has(row.barcode));
    if (!checked) {
      onStagedAdditionsChange(retained);
      setNotice(`이 검색결과의 추가 대기 ${selectedCandidates.length}종을 선택 해제했습니다.`);
      return;
    }
    const additions = selectableCandidates.flatMap((candidate) => {
      const targetQuantity = quantity(quantities[candidate.barcode] ?? candidate.bundleUnit);
      return isPurchaseDraftQuantityUnit(targetQuantity, candidate.bundleUnit)
        ? [{ ...candidate, targetQuantity }]
        : [];
    });
    onStagedAdditionsChange([...retained, ...additions]);
    setNotice(
      `${additions.length}종을 현재 발주안 추가 대기에 넣었습니다. 아래 4단계에서 재계산 없이 저장하세요.`,
    );
  }

  function toggleOne(barcode: string, checked: boolean) {
    const candidate = candidates.find((row) => row.barcode === barcode);
    if (!candidate || candidate.inDraft) return;
    const retained = stagedAdditions.filter((row) => row.barcode !== barcode);
    if (!checked) {
      onStagedAdditionsChange(retained);
      return;
    }
    const targetQuantity = quantity(quantities[barcode] ?? candidate.bundleUnit);
    if (!isPurchaseDraftQuantityUnit(targetQuantity, candidate.bundleUnit)) {
      setNotice(purchaseDraftQuantityUnitMessage(candidate.bundleUnit));
      return;
    }
    onStagedAdditionsChange([...retained, { ...candidate, targetQuantity }]);
    setNotice(`${barcode} ${targetQuantity.toLocaleString("ko-KR")}개를 현재 발주안 추가 대기에 넣었습니다.`);
  }

  function updateQuantity(candidate: ManualDraftCandidate, value: unknown) {
    const targetQuantity = quantity(value);
    setQuantities((current) => ({ ...current, [candidate.barcode]: targetQuantity }));
    if (candidate.inDraft) {
      onStagedDraftQuantityChange(candidate.barcode, targetQuantity);
      setNotice(
        isPurchaseDraftQuantityUnit(targetQuantity, candidate.bundleUnit)
          ? targetQuantity === candidate.currentDraftQuantity
            ? `${candidate.barcode} 수량 변경을 취소했습니다.`
            : `${candidate.barcode} 목표수량 ${targetQuantity.toLocaleString("ko-KR")}개를 재계산 대기에 넣었습니다.`
          : purchaseDraftQuantityUnitMessage(candidate.bundleUnit),
      );
      return;
    }
    if (!stagedByBarcode.has(candidate.barcode)) return;
    if (!isPurchaseDraftQuantityUnit(targetQuantity, candidate.bundleUnit)) {
      onStagedAdditionsChange(
        stagedAdditions.filter((row) => row.barcode !== candidate.barcode),
      );
      setNotice(`${candidate.barcode}는 수량이 올바르지 않아 계산 대기에서 뺐습니다.`);
      return;
    }
    onStagedAdditionsChange(
      stagedAdditions.map((row) =>
        row.barcode === candidate.barcode ? { ...row, targetQuantity } : row,
      ),
    );
  }

  function applyBulkQuantity() {
    const targetQuantity = quantity(bulkQuantity);
    const selected = new Set(selectedCandidates.map((candidate) => candidate.barcode));
    if (!selected.size) {
      setNotice("먼저 일괄수량을 적용할 추가 품목을 체크하세요.");
      return;
    }
    const incompatible = selectedCandidates.find(
      (candidate) => !isPurchaseDraftQuantityUnit(targetQuantity, candidate.bundleUnit),
    );
    if (incompatible) {
      setNotice(
        `${incompatible.barcode}: ${purchaseDraftQuantityUnitMessage(incompatible.bundleUnit)}`,
      );
      return;
    }
    setQuantities((current) => {
      const next = { ...current };
      for (const barcode of selected) next[barcode] = targetQuantity;
      return next;
    });
    onStagedAdditionsChange(
      applyManualDraftBulkQuantity(stagedAdditions, selected, targetQuantity),
    );
    setNotice(
      `선택한 ${selected.size}종의 목표수량을 모두 ${targetQuantity.toLocaleString("ko-KR")}개로 맞췄습니다.`,
    );
  }

  function moveToRecalculate() {
    if (movingToRecalculate) return;
    setMovingToRecalculate(true);
    setNotice("4단계 변경 저장 영역으로 이동 중입니다.");
    window.requestAnimationFrame(() => {
      const target = document.getElementById("purchase-draft-recalculate");
      if (!target) {
        setMovingToRecalculate(false);
        setNotice("4단계 변경 저장 영역을 찾지 못했습니다. 화면을 새로고침한 뒤 다시 시도하세요.");
        return;
      }
      const nextUrl = new URL(window.location.href);
      nextUrl.hash = "purchase-draft-recalculate";
      window.history.replaceState(window.history.state, "", nextUrl);
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      target.focus({ preventScroll: true });
      moveTimerRef.current = window.setTimeout(() => {
        setMovingToRecalculate(false);
        setNotice("4단계로 이동했습니다. 초록색 '재계산 없이 변경 저장' 버튼을 눌러 반영하세요.");
        moveTimerRef.current = null;
      }, 650);
    });
  }

  return (
    <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <span className="text-xs font-black tracking-[0.12em] text-amber-700">
            PURCHASE RUN · STEP 3
          </span>
          <h2 className="mt-1 text-xl font-black text-slate-950">주문품목 추가</h2>
          <p className="mt-2 max-w-5xl text-sm leading-6 text-slate-700">
            옵션별 가격 차이가 큰 상품은 발주안에 추가하기 전에 마켓의 추가금 허용 범위를 확인하세요. 현재 Draft에 없는 상품을 검색해 체크하면 현재 발주안 추가 대기에 넣습니다. 입력한 수량 그대로 저장하며 판매·재고 기준 전체 재계산은 실행하지 않습니다.
          </p>
          <p className="mt-1 max-w-5xl text-xs font-bold leading-5 text-amber-800">
            아래 4단계의 초록색 저장 버튼을 누르기 전까지 기존 Draft와 주문·입고 원장은 바뀌지 않습니다.
          </p>
        </div>
        <span className="rounded-full border border-amber-300 bg-white px-3 py-1.5 text-xs font-black text-amber-800">
          입력 수량 그대로 · 저장 전 원장 미변경
        </span>
      </div>

      {status !== "DRAFT" ? (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-bold text-slate-600">
          실제 주문 기록이 시작된 Draft라 추가 기능을 잠갔습니다.
        </div>
      ) : (
        <>
          <form onSubmit={(event) => void search(event)} className="mt-4">
            <label htmlFor="manual-draft-product-search" className="mb-2 block text-sm font-black text-slate-800">
              B-code · 모델번호 · 모델명 · 상품명으로 여러 건 검색
            </label>
            <div className="flex flex-col gap-2 md:flex-row">
              <input
                id="manual-draft-product-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="예: BBA2-2, AAA092, 토끼브로치 (콤마·줄바꿈으로 여러 건)"
                className="min-w-0 flex-1 rounded-xl border border-amber-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900 outline-none focus:border-amber-500"
              />
              <button
                type="submit"
                disabled={searching}
                className="rounded-xl bg-amber-600 px-5 py-3 text-sm font-black text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {searching ? "검색 중..." : "주문품목 여러 건 검색"}
              </button>
            </div>
            <p className="mt-2 text-xs font-semibold text-slate-600">
              콤마(,), 세미콜론 또는 줄바꿈으로 구분해 최대 {MANUAL_DRAFT_SEARCH_TERM_LIMIT}개까지 검색합니다. 중복 검색어와 중복 B-code는 한 번만 표시합니다.
            </p>
          </form>

          {notice ? (
            <div className="mt-3 rounded-xl border border-amber-200 bg-white px-4 py-3 text-sm font-bold text-slate-800">
              {notice}
            </div>
          ) : null}

          {candidates.length ? (
            <div className="mt-4 overflow-hidden rounded-xl border border-amber-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-100 bg-amber-50/70 px-4 py-3">
                <div className="text-sm font-bold text-slate-700">
                  이 검색결과에서 계산 대기 <strong className="text-amber-800">{selectedCandidates.length}건</strong>
                  {selectedCandidates.length ? (
                    <span> · 총 {selectedTotalQuantity.toLocaleString("ko-KR")}개</span>
                  ) : null}
                </div>
                <span className="rounded-lg bg-white px-3 py-2 text-xs font-black text-amber-900">
                  전체 계산 대기 {stagedAdditions.length}종
                </span>
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-white p-2">
                  <label htmlFor="manual-draft-bulk-quantity" className="text-xs font-black text-slate-700">
                    선택 품목 일괄수량
                  </label>
                  <input
                    id="manual-draft-bulk-quantity"
                    type="number"
                    min={1}
                    max={9999}
                    step={1}
                    value={bulkQuantity}
                    onChange={(event) => setBulkQuantity(quantity(event.target.value))}
                    className="w-24 rounded-lg border border-amber-300 px-3 py-2 text-right text-sm font-black text-slate-900 outline-none focus:border-amber-500"
                  />
                  <button
                    type="button"
                    onClick={applyBulkQuantity}
                    disabled={!selectedCandidates.length}
                    className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-black text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    선택 {selectedCandidates.length}종에 적용
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-[1040px] w-full text-left text-xs">
                  <thead className="border-b border-amber-100 bg-amber-50 font-black text-slate-600">
                    <tr>
                      <th className="w-14 px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          disabled={!selectableCandidates.length}
                          onChange={(event) => toggleAll(event.target.checked)}
                          aria-label="추가 가능한 B-code 전체선택"
                          className="h-4 w-4 accent-amber-600"
                        />
                      </th>
                      <th className="px-3 py-3">B-code</th>
                      <th className="px-3 py-3">모델번호</th>
                      <th className="px-3 py-3">상품 / 옵션</th>
                      <th className="px-3 py-3 text-right">현재 Draft</th>
                      <th className="px-3 py-3 text-right">다른 미입고</th>
                      <th className="px-3 py-3 text-right">목표수량(고정)</th>
                      <th className="px-3 py-3">반영</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100">
                    {candidates.map((candidate) => (
                      <tr key={candidate.barcode} className="align-middle">
                        <td className="px-3 py-3 text-center">
                          <input
                            type="checkbox"
                            checked={stagedByBarcode.has(candidate.barcode) && !candidate.inDraft}
                            disabled={candidate.inDraft}
                            onChange={(event) =>
                              toggleOne(candidate.barcode, event.target.checked)
                            }
                            aria-label={`${candidate.barcode} 일괄 추가 선택`}
                            className="h-4 w-4 accent-amber-600"
                          />
                        </td>
                        <td className="px-3 py-3 font-black text-slate-950">{candidate.barcode}</td>
                        <td className="px-3 py-3 font-semibold text-slate-700">{candidate.modelNo || "-"}</td>
                        <td className="max-w-[360px] px-3 py-3">
                          <strong className="block text-slate-900">{candidate.productName}</strong>
                          {optionWarnings[candidate.barcode]?.length > 0 && <strong className="block text-xs text-amber-800">{optionWarnings[candidate.barcode].join(", ")} 옵션 추가금 거절 이력 · 발주 전 확인</strong>}
                          <span className="mt-1 block text-slate-500">옵션 · {candidate.optionName || "단품"}</span>
                          <span className="mt-1 block font-black text-emerald-700">소분단위 · {candidate.bundleUnit.toLocaleString("ko-KR")}개</span>
                        </td>
                        <td className="px-3 py-3 text-right font-bold text-slate-700">
                          {candidate.inDraft ? `${candidate.currentDraftQuantity.toLocaleString("ko-KR")}개` : "없음"}
                        </td>
                        <td className={`px-3 py-3 text-right font-black ${candidate.otherOpenQuantity > 0 ? "text-rose-700" : "text-slate-400"}`}>
                          {candidate.otherOpenQuantity > 0 ? `${candidate.otherOpenQuantity.toLocaleString("ko-KR")}개` : "0"}
                        </td>
                        <td className="px-3 py-3 text-right">
                          <input
                            type="number"
                            min={candidate.bundleUnit}
                            max={maximumPurchaseDraftQuantity(candidate.bundleUnit)}
                            step={candidate.bundleUnit}
                            value={
                              candidate.inDraft
                                ? stagedDraftQuantities[candidate.barcode] ?? quantities[candidate.barcode] ?? candidate.currentDraftQuantity
                                : stagedByBarcode.get(candidate.barcode)?.targetQuantity ?? quantities[candidate.barcode] ?? candidate.bundleUnit
                            }
                            onChange={(event) => updateQuantity(candidate, event.target.value)}
                            aria-label={`${candidate.barcode} 목표수량`}
                            className="w-28 rounded-lg border border-amber-300 px-3 py-2 text-right font-black text-slate-900 outline-none focus:border-amber-500"
                          />
                        </td>
                        <td className="px-3 py-3">
                          <span className={`inline-flex rounded-lg px-3 py-2 font-black ${candidate.inDraft ? "bg-slate-100 text-slate-500" : stagedByBarcode.has(candidate.barcode) ? "bg-amber-100 text-amber-900" : "bg-slate-50 text-slate-500"}`}>
                            {candidate.inDraft
                              ? stagedDraftQuantities[candidate.barcode] === undefined
                                ? "현재 수량 유지"
                                : isPurchaseDraftQuantityUnit(stagedDraftQuantities[candidate.barcode], candidate.bundleUnit)
                                  ? "수량 변경 대기"
                                  : `소분 ${candidate.bundleUnit}개 확인`
                              : stagedByBarcode.has(candidate.barcode)
                                ? "고정·재계산 대기"
                                : "체크하면 대기"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-amber-100 bg-amber-50/70 px-4 py-3">
                <p className="text-xs font-bold leading-5 text-slate-700">
                  추가할 행을 체크하고 수량을 입력하세요. 이미 초안에 있는 행도 이 표의 목표수량에서 바로 수정할 수 있습니다.
                </p>
                {stagedAdditions.length > 0 || Object.keys(stagedDraftQuantities).length > 0 ? (
                  <button
                    type="button"
                    onClick={moveToRecalculate}
                    disabled={movingToRecalculate}
                    aria-busy={movingToRecalculate}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-4 py-3 text-sm font-black text-white hover:bg-blue-800 disabled:cursor-wait disabled:bg-blue-500"
                  >
                    {movingToRecalculate ? (
                      <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-white border-r-transparent" />
                    ) : null}
                    {movingToRecalculate ? "4단계로 이동 중..." : "선택 완료 · 4단계 변경 저장으로 이동"}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
