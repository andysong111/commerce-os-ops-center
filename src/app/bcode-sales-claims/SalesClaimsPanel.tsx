"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  analyticsSchema,
  claimCount,
  claimKinds,
  claimLabels,
  emptyMetrics,
  periodMonths,
  sumMetrics,
  type AnalyticsMonth,
  type Metrics,
} from "@/lib/bcodeSalesClaims";

const fmt = new Intl.NumberFormat("ko-KR");
const panel = "rounded-xl border border-slate-200 bg-white p-4 sm:p-5";
const control = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm";
const colors = {
  returns: "#d97706",
  cancellations: "#be123c",
  exchanges: "#7c3aed",
  other: "#64748b",
};
type Sku = { bcode: string; name: string; metrics: Metrics };
type Point = { label: string; metrics: Metrics; noRecords: boolean };
type Load = {
  key: string;
  reports?: AnalyticsMonth[];
  done?: number;
  error?: string;
  login?: boolean;
};

function saveData(reports: AnalyticsMonth[]) {
  const payload = {
    schema: analyticsSchema,
    timezone: "Asia/Seoul",
    dateBasis: "shopling_i_dt",
    currency: "KRW",
    revenueBasis:
      "regular_order_unit_price_times_order_quantity_before_refunds",
    quantityBasis: "ordered_listing_units",
    claimBasis: "distinct_claim_key_by_receipt_date",
    months: reports,
  };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(payload)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download =
    "B코드-매출-클레임_" +
    reports[0].month +
    "_" +
    reports.at(-1)!.through +
    ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Trend({ points, claims }: { points: Point[]; claims?: boolean }) {
  const value = (row: Metrics) => (claims ? claimCount(row) : row.grossKrw);
  const max = Math.max(...points.map((p) => value(p.metrics)), 0);
  const unit = claims ? "건" : "원";
  const title = claims ? "클레임 접수" : "상품 주문매출";
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-sm font-bold">{title}</h3>
        <span className="text-xs text-slate-500">
          최대 {fmt.format(max)}
          {unit}
        </span>
      </div>
      <div
        className="flex h-32 items-end gap-px border-b border-slate-300 bg-slate-50 px-1"
        role="img"
        aria-label={title + " 추이"}
      >
        {points.map((p) => (
          <div
            key={p.label}
            className="flex h-full min-w-0 flex-1 flex-col justify-end"
            style={
              p.noRecords
                ? {
                    background:
                      "repeating-linear-gradient(135deg,transparent,transparent 4px,#e2e8f0 5px,#e2e8f0 6px)",
                  }
                : undefined
            }
            title={
              p.label +
              " · " +
              (p.noRecords
                ? "API 기록 없음"
                : fmt.format(value(p.metrics)) + unit)
            }
          >
            {claims ? (
              claimKinds.map((kind) => (
                <div
                  key={kind}
                  style={{
                    backgroundColor: colors[kind],
                    height: (max ? (p.metrics[kind] / max) * 100 : 0) + "%",
                  }}
                />
              ))
            ) : (
              <div
                className="rounded-t-sm bg-teal-700"
                style={{
                  height: (max ? (p.metrics.grossKrw / max) * 100 : 0) + "%",
                }}
              />
            )}
          </div>
        ))}
      </div>
      <div
        className="mt-1 flex gap-px px-1 text-center text-[10px] text-slate-500"
        aria-hidden="true"
      >
        {points.map((p, index) => {
          const unit = p.label.length === 7 ? "월" : "일";
          const dayOrMonth = Number(p.label.slice(-2));
          const show = unit === "월" || index === 0 || dayOrMonth % 5 === 0;
          return (
            <span key={p.label} className="min-w-0 flex-1 whitespace-nowrap">
              {show ? dayOrMonth + unit : ""}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function buildPoints(reports: AnalyticsMonth[], bcode: string) {
  return reports.flatMap((report) => {
    const daily = reports.length === 1;
    const count = daily ? Number(report.through.slice(-2)) : 1;
    const points = Array.from({ length: count }, (_, i) => ({
      label: daily
        ? report.month + "-" + String(i + 1).padStart(2, "0")
        : report.month,
      metrics: emptyMetrics(),
      noRecords: !report.quality.ordersRead && !report.quality.claimsRead,
    }));
    for (const day of report.days)
      if (day.bcode === bcode)
        sumMetrics(
          points[daily ? Number(day.day.slice(-2)) - 1 : 0].metrics,
          day,
        );
    return points;
  });
}
function SkuDetail({ sku, reports }: { sku: Sku; reports: AnalyticsMonth[] }) {
  const points = buildPoints(reports, sku.bcode);
  const m = sku.metrics;
  return (
    <section className={panel} aria-label="선택한 B코드 분석">
      <h2 className="text-xl font-bold">
        {sku.bcode}{" "}
        <span className="text-base font-medium text-slate-600">{sku.name}</span>
      </h2>
      <div className="my-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ["상품 주문매출", fmt.format(m.grossKrw) + "원"],
          ["판매수량 · 주문 단위", fmt.format(m.orderUnits) + "개"],
          ["클레임 접수기록", fmt.format(claimCount(m)) + "건"],
          ["완료 표시된 기록", fmt.format(m.completedClaims) + "건"],
        ].map(([label, v]) => (
          <div className="rounded-lg bg-slate-50 px-3 py-3" key={label}>
            <p className="text-xs text-slate-600">{label}</p>
            <p className="mt-1 text-lg font-bold tabular-nums">{v}</p>
          </div>
        ))}
      </div>
      {m.unpricedLines > 0 && (
        <p className="mb-3 text-sm text-amber-800">
          단가 미확인 {m.unpricedLines}행을 매출 금액에서 제외했습니다.
        </p>
      )}
      <div className="grid gap-6 md:grid-cols-2">
        <Trend points={points} />
        <Trend points={points} claims />
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-3 text-xs">
        {claimKinds.map((k) => (
          <span key={k}>
            <i
              className="mr-1 inline-block size-2 rounded-full"
              style={{ backgroundColor: colors[k] }}
            />
            {claimLabels[k]} {fmt.format(m[k])}건
          </span>
        ))}
      </div>
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer font-semibold">
          기간별 상세 수치
        </summary>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full whitespace-nowrap text-right text-xs">
            <thead>
              <tr>
                {[
                  "기간",
                  "주문매출(원)",
                  "판매수량",
                  ...claimKinds.map((k) => claimLabels[k]),
                  "완료 표시",
                ].map((h) => (
                  <th key={h} className="p-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr className="border-t border-slate-100" key={p.label}>
                  <th className="p-2">{p.label}</th>
                  {[
                    p.metrics.grossKrw,
                    p.metrics.orderUnits,
                    ...claimKinds.map((k) => p.metrics[k]),
                    p.metrics.completedClaims,
                  ].map((n, i) => (
                    <td className="p-2" key={i}>
                      {p.noRecords ? "—" : fmt.format(n)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function Results({ reports }: { reports: AnalyticsMonth[] }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("sales");
  const [choice, setChoice] = useState("");
  const [limit, setLimit] = useState(15);
  const rows = useMemo(() => {
    const map = new Map<string, Sku>();
    for (const report of reports)
      for (const d of report.days) {
        const row = map.get(d.bcode) ?? {
          bcode: d.bcode,
          name: "",
          metrics: emptyMetrics(),
        };
        row.name = report.products[d.bcode] || row.name;
        sumMetrics(row.metrics, d);
        map.set(d.bcode, row);
      }
    const needle = query.trim().toLowerCase();
    return [...map.values()]
      .filter((r) => (r.bcode + " " + r.name).toLowerCase().includes(needle))
      .sort(
        (a, b) =>
          (sort === "claims"
            ? claimCount(b.metrics) - claimCount(a.metrics)
            : b.metrics.grossKrw - a.metrics.grossKrw) ||
          a.bcode.localeCompare(b.bcode),
      );
  }, [reports, query, sort]);
  const selected = rows.find((r) => r.bcode === choice) ?? rows[0];
  const total = (field: keyof AnalyticsMonth["quality"]) =>
    reports.reduce((n, r) => n + r.quality[field], 0);
  const unpriced = reports.reduce(
    (n, r) => n + r.days.reduce((a, d) => a + d.unpricedLines, 0),
    0,
  );
  const emptyMonths = reports
    .filter((r) => !r.quality.ordersRead && !r.quality.claimsRead)
    .map((r) => r.month);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
        <span>
          {reports[0].month}-01 ~ {reports.at(-1)!.through} · 원본 주문{" "}
          {fmt.format(total("ordersRead"))}행 · 클레임{" "}
          {fmt.format(total("claimsRead"))}행
        </span>
        <button className={control} onClick={() => saveData(reports)}>
          분석자료 저장 (JSON)
        </button>
      </div>
      <div className="rounded-lg bg-amber-50 px-4 py-2 text-xs leading-6 text-amber-950">
        B코드 미연결 주문 {fmt.format(total("unmatchedOrders"))}행 · 클레임{" "}
        {fmt.format(total("unmatchedClaims"))}건{" ｜ "}일반주문 외{" "}
        {fmt.format(total("excludedOrderTypes"))}행 · 수량 오류{" "}
        {fmt.format(total("invalidOrders"))}행 · 단가 미확인{" "}
        {fmt.format(unpriced)}행
        {!!emptyMonths.length && (
          <p>API 기록 없음 · {emptyMonths.join(", ")} (판매 여부 미확인)</p>
        )}
        <p>
          기준월 수집 시각{" "}
          {new Date(reports.at(-1)!.collectedAt).toLocaleString("ko-KR", {
            timeZone: "Asia/Seoul",
          })}{" "}
          KST
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          aria-label="B코드 또는 상품명 검색"
          placeholder="B코드 또는 상품명 검색"
          className={control + " flex-1"}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(15);
          }}
        />
        <select
          aria-label="상품 정렬"
          className={control}
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="sales">주문매출 높은 순</option>
          <option value="claims">클레임 많은 순</option>
        </select>
      </div>
      {selected ? (
        <SkuDetail sku={selected} reports={reports} />
      ) : (
        <p className={panel}>
          {query
            ? "검색 결과가 없습니다."
            : "이 기간에 B코드와 연결된 기록이 없습니다."}
        </p>
      )}
      {!!rows.length && (
        <section className={panel}>
          <h2 className="mb-3 font-bold">
            상품 비교{" "}
            <span className="text-sm font-normal text-slate-500">
              {fmt.format(rows.length)}개 B코드
            </span>
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[580px] text-right text-sm tabular-nums">
              <thead className="bg-slate-50 text-xs text-slate-600">
                <tr>
                  {[
                    "B코드 · 상품",
                    "주문매출(원)",
                    "판매수량",
                    "반품",
                    "취소",
                    "교환",
                    "기타",
                  ].map((s, i) => (
                    <th
                      key={s}
                      className={"px-2 py-2 " + (!i ? "text-left" : "")}
                    >
                      {s}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, limit).map((r) => (
                  <tr
                    key={r.bcode}
                    className={
                      "border-t border-slate-100 " +
                      (selected?.bcode === r.bcode ? "bg-teal-50" : "")
                    }
                  >
                    <th className="p-2 text-left">
                      <button
                        className="text-left text-teal-900 underline"
                        onClick={() => setChoice(r.bcode)}
                      >
                        {r.bcode}
                      </button>
                      <p className="max-w-[24rem] text-xs font-normal text-slate-600">
                        {r.name}
                      </p>
                    </th>
                    {[
                      r.metrics.grossKrw,
                      r.metrics.orderUnits,
                      ...claimKinds.map((k) => r.metrics[k]),
                    ].map((n, i) => (
                      <td key={i} className="px-2">
                        {fmt.format(n)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > limit && (
            <button
              className={control + " mt-3"}
              onClick={() => setLimit((n) => n + 30)}
            >
              상품 더 보기
            </button>
          )}
        </section>
      )}
      <p className="text-xs leading-6 text-slate-600">
        주문매출은 일반 주문의 판매단가 × 주문수량이며 취소·반품 차감 전
        금액입니다. 클레임은 수량이 아닌 관리번호별 기록 건수입니다. 기준일은
        한국 시간의 샵플링 주문 수집일·클레임 접수일입니다. 현재 월은 수집
        시점까지 표시합니다.
      </p>
    </>
  );
}

export function SalesClaimsPanel({ today }: { today: string }) {
  const [last, setLast] = useState(today.slice(0, 7));
  const [length, setLength] = useState(1);
  const [retry, setRetry] = useState(0);
  const [load, setLoad] = useState<Load>({ key: "" });
  const saved = useRef(
    new Map<string, { time: number; report: AnalyticsMonth }>(),
  );
  const key = [last, length, retry].join("/");
  useEffect(() => {
    if (!last) return;
    const controller = new AbortController();
    async function collect() {
      const reports: AnalyticsMonth[] = [];
      try {
        for (const month of periodMonths(last, length)) {
          const cached = saved.current.get(month);
          const ttl = month === today.slice(0, 7) ? 300_000 : 86_400_000;
          let report =
            cached && Date.now() - cached.time < ttl ? cached.report : null;
          if (!report) {
            const response = await fetch(
              "/api/bcode-sales-claims?month=" + month,
              { signal: controller.signal, cache: "no-store" },
            );
            const payload = await response.json();
            if (!response.ok) {
              if (!controller.signal.aborted)
                setLoad({
                  key,
                  error:
                    month + " · " + (payload.error || "조회에 실패했습니다."),
                  login: response.status === 401,
                });
              return;
            }
            if (
              payload.schema !== analyticsSchema ||
              payload.month !== month ||
              !Array.isArray(payload.days)
            )
              throw new Error();
            report = payload as AnalyticsMonth;
            saved.current.set(month, { time: Date.now(), report });
          }
          if (controller.signal.aborted) return;
          reports.push(report);
          setLoad(
            reports.length === length
              ? { key, reports }
              : { key, done: reports.length },
          );
        }
      } catch {
        if (!controller.signal.aborted)
          setLoad({
            key,
            error: "월별 자료를 불러오지 못했습니다. 다시 조회해 주세요.",
          });
      }
    }
    void collect();
    return () => controller.abort();
  }, [last, length, retry, key, today]);
  const state = load.key === key ? load : null;
  return (
    <div className="space-y-4">
      <div className={panel + " flex flex-wrap items-center gap-3"}>
        <label className="text-sm font-semibold">
          기준월{" "}
          <input
            type="month"
            className={control}
            max={today.slice(0, 7)}
            value={last}
            onChange={(e) => {
              if (e.target.value && e.target.validity.valid)
                setLast(e.target.value);
            }}
          />
        </label>
        <div className="flex gap-1" aria-label="분석 기간">
          {[1, 3, 6, 12].map((n) => (
            <button
              key={n}
              aria-pressed={length === n}
              className={
                control +
                (length === n ? " border-teal-800 bg-teal-800! text-white" : "")
              }
              onClick={() => setLength(n)}
            >
              {n === 12 ? "1년" : n + "개월"}
            </button>
          ))}
        </div>
        <button
          className="ml-auto text-sm font-semibold text-teal-800 underline"
          onClick={() => {
            saved.current.clear();
            setRetry((n) => n + 1);
          }}
        >
          다시 조회
        </button>
      </div>
      {state?.reports ? (
        <Results reports={state.reports} />
      ) : state?.error ? (
        <div role="alert" className={panel + " text-rose-800"}>
          {state.error}{" "}
          {state.login && (
            <Link href="/login?next=/bcode-sales-claims" className="underline">
              운영 계정 로그인
            </Link>
          )}
        </div>
      ) : (
        <p role="status" className={panel}>
          월별 자료 확인 중 · {state?.done ?? 0}/{length}개월
        </p>
      )}
    </div>
  );
}
