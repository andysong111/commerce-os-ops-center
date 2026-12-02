import { useMemo, useState } from "react";
import {
  comparisonValue,
  metricColumns,
  metricValue,
  periodCaption,
  shortPeriod,
  sortedComparisonRows,
  type ComparisonSku,
  type NumericKey,
  type TrendInterval,
  type TrendPeriod,
} from "@/lib/bcodeSalesClaimsComparison";
import { TimeSeriesChart } from "./TimeSeriesChart";

const fmt = new Intl.NumberFormat("ko-KR");
const heat = {
  sales: ["#f1f5f9", "#e2f4f1", "#b8e4dc", "#78c9b9", "#268c7d", "#115e59"],
  claims: ["#f1f5f9", "#fff1f2", "#ffd2db", "#f5a1b1", "#bf526e", "#881337"],
};

export function skuLabel(sku: ComparisonSku) {
  return sku.label
    ? sku.label.modelName + " · " + sku.label.optionName
    : "기준정보 미확인";
}

function Ranking({
  rows,
  periods,
  interval,
  metric,
  unit,
  peak,
  selected,
  onSelect,
}: {
  rows: ComparisonSku[];
  periods: TrendPeriod[];
  interval: TrendInterval;
  metric: NumericKey;
  unit: string;
  peak: number;
  selected?: string;
  onSelect: (code: string) => void;
}) {
  const size = 6;
  const [offsetFromEnd, setOffsetFromEnd] = useState(0);
  const last = Math.max(0, periods.length - size);
  const start = Math.max(0, last - offsetFromEnd);
  const visible = periods.slice(start, start + size);
  const palette =
    metric === "grossKrw" || metric === "orderUnits" ? heat.sales : heat.claims;
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold">
          상품 순위와 구간별 실적{" "}
          <span className="text-xs font-normal text-slate-500">({unit})</span>
        </h3>
        <div className="flex items-center gap-1.5 text-xs text-slate-600">
          {periods.length > size && (
            <>
              <button
                type="button"
                aria-label="이전 구간"
                disabled={!start}
                onClick={() =>
                  setOffsetFromEnd(last - Math.max(0, start - size))
                }
                className="rounded border border-slate-300 px-2 py-1 disabled:opacity-30"
              >
                ‹ 이전
              </button>
              <span>
                {shortPeriod(visible[0], interval)} ~{" "}
                {shortPeriod(visible[visible.length - 1], interval)}
              </span>
              <button
                type="button"
                aria-label="다음 구간"
                disabled={start === last}
                onClick={() =>
                  setOffsetFromEnd(last - Math.min(last, start + size))
                }
                className="rounded border border-slate-300 px-2 py-1 disabled:opacity-30"
              >
                다음 ›
              </button>
            </>
          )}
          <span className="ml-2">낮음</span>
          {palette.slice(1).map((c) => (
            <i
              key={c}
              className="h-2.5 w-3 rounded-sm"
              style={{ backgroundColor: c }}
            />
          ))}
          <span>높음</span>
        </div>
      </div>
      <div
        role="region"
        aria-label="상품별 비교 그래프"
        tabIndex={0}
        className="max-h-[23rem] overflow-auto rounded-lg border border-slate-200"
      >
        <table
          aria-label="상품 순위와 구간별 실적"
          className="w-full border-separate border-spacing-0 text-right text-xs tabular-nums"
        >
          <thead className="sticky top-0 z-20 bg-slate-100 text-slate-600">
            <tr>
              <th
                scope="col"
                className="sticky left-0 z-10 min-w-24 bg-slate-100 px-2 py-2 text-left sm:min-w-32 sm:px-3"
              >
                B코드 · 모델/옵션
              </th>
              <th scope="col" className="hidden min-w-24 px-3 sm:table-cell">
                기간 합계
              </th>
              {visible.map((p) => (
                <th
                  scope="col"
                  key={p.label}
                  title={periodCaption(p)}
                  className="min-w-16 whitespace-nowrap px-1 py-2 text-center sm:min-w-[5.5rem] sm:px-2"
                >
                  {shortPeriod(p, interval)}
                  {interval === "week" && (
                    <span className="ml-1 text-[10px] font-normal">주</span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((sku, rank) => (
              <tr key={sku.bcode} className="group">
                <th
                  scope="row"
                  className={
                    "sticky left-0 z-10 border-b border-slate-100 px-2 py-2 text-left sm:px-3 " +
                    (selected === sku.bcode ? "bg-teal-50" : "bg-white")
                  }
                >
                  <button
                    type="button"
                    aria-pressed={selected === sku.bcode}
                    onClick={() => onSelect(sku.bcode)}
                    className="flex w-full items-center gap-2 rounded text-left hover:underline"
                  >
                    <span className="hidden w-5 shrink-0 text-center text-xs font-medium text-slate-500 sm:block">
                      {rank + 1}
                    </span>
                    <span>
                      <span className="block font-bold text-slate-900">
                        {sku.bcode}
                      </span>
                      <span className="block max-w-32 font-normal text-slate-600 sm:max-w-52">
                        {skuLabel(sku)}
                      </span>
                      <span className="block text-[10px] font-medium text-slate-700 sm:hidden">
                        합계 {fmt.format(comparisonValue(sku, metric))}
                        {unit}
                      </span>
                    </span>
                  </button>
                </th>
                <td className="hidden border-b border-slate-100 px-3 font-bold text-slate-900 sm:table-cell">
                  {fmt.format(comparisonValue(sku, metric))}
                </td>
                {visible.map((p) => {
                  const bucket = sku.periods.get(p.label);
                  const value = bucket ? metricValue(bucket, metric) : 0;
                  const shade =
                    value && peak
                      ? Math.ceil(
                          Math.sqrt(value / peak) * (palette.length - 1),
                        )
                      : 0;
                  return (
                    <td
                      key={p.label}
                      title={
                        periodCaption(p) +
                        " · " +
                        (p.noRecords
                          ? "자료 없음"
                          : fmt.format(value) +
                            unit +
                            (p.partialRecords ? " · 일부 자료 없음" : ""))
                      }
                      className="border-b border-slate-100 p-0.5 text-center"
                    >
                      <span
                        className="block rounded px-1 py-2.5"
                        style={{
                          backgroundColor: p.noRecords
                            ? "#f8fafc"
                            : palette[shade],
                          color: shade >= 4 ? "white" : "#334155",
                        }}
                      >
                        {p.noRecords ? "—" : fmt.format(value)}
                        {p.partialRecords ? "*" : ""}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {periods.some((p) => p.noRecords || p.partialRecords) && (
        <p className="mt-1 text-xs text-slate-600">
          — 자료 없음 · * 일부 날짜의 자료 없음
        </p>
      )}
    </div>
  );
}

export function BcodeComparisonChart({
  rows,
  total,
  periods,
  interval,
  selected,
  onSelect,
  emptyText,
}: {
  rows: ComparisonSku[];
  total: number;
  periods: TrendPeriod[];
  interval: TrendInterval;
  selected?: string;
  onSelect: (code: string) => void;
  emptyText: string;
}) {
  const [metric, setMetric] = useState<NumericKey>("grossKrw");
  const money = metric === "grossKrw",
    sales = money || metric === "orderUnits";
  const unit = money ? "원" : sales ? "개" : "건";
  const title = metricColumns
    .find(([key]) => key === metric)![1]
    .replace("(원)", "");
  const data = useMemo(() => {
    const sorted = sortedComparisonRows(rows, "", {
      key: metric,
      direction: "descending",
    });
    const sums = new Map<string, number>();
    let peak = 0,
      totalValue = 0;
    for (const sku of sorted) {
      totalValue += comparisonValue(sku, metric);
      for (const [date, bucket] of sku.periods) {
        const value = metricValue(bucket, metric);
        sums.set(date, (sums.get(date) ?? 0) + value);
        peak = Math.max(peak, value);
      }
    }
    const values = periods.map((p) => sums.get(p.label) ?? 0);
    return { sorted, totalValue, peak, values };
  }, [rows, metric, periods]);
  return (
    <section
      className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
      aria-label="B코드 전체 비교"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-lg font-bold tracking-tight">B코드 전체 비교</h2>
          <span aria-live="polite" className="text-xs text-slate-600">
            전체 {fmt.format(total)}개 중 {fmt.format(rows.length)}개 표시
          </span>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          비교 지표
          <select
            value={metric}
            onChange={(e) => setMetric(e.target.value as NumericKey)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5"
          >
            {metricColumns.map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {rows.length ? (
        <>
          <div className="mb-5 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <p className="text-xs font-medium text-slate-600">
              표시 상품의 {title} 합계
            </p>
            <p className="mb-4 mt-1 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
              {fmt.format(data.totalValue)}
              <span className="ml-1 text-base font-medium">{unit}</span>
            </p>
            <TimeSeriesChart
              key={interval}
              title={"표시 상품 " + title}
              color={sales ? "#0f766e" : "#9f1239"}
              periods={periods}
              values={data.values}
              interval={interval}
              unit={unit}
            />
          </div>
          <Ranking
            key={interval + periods[0].start + periods.at(-1)!.end}
            rows={data.sorted}
            periods={periods}
            interval={interval}
            unit={unit}
            metric={metric}
            peak={data.peak}
            selected={selected}
            onSelect={onSelect}
          />
        </>
      ) : (
        <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
          {emptyText}
        </p>
      )}
    </section>
  );
}
