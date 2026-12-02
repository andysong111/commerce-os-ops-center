import { useMemo, useState } from "react";
import {
  comparisonValue,
  metricColumns,
  metricValue,
  sortedComparisonRows,
  type ComparisonSku,
  type NumericKey,
} from "@/lib/bcodeSalesClaimsComparison";

const number = new Intl.NumberFormat("ko-KR");
const columns =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)] items-center gap-3 px-3 sm:gap-5 sm:px-4";
const missing =
  "repeating-linear-gradient(135deg,transparent,transparent 3px,#cbd5e1 4px,#cbd5e1 5px)";

export function skuLabel(sku: ComparisonSku) {
  return sku.label
    ? sku.label.modelName + " · " + sku.label.optionName
    : "기준정보 미확인";
}

export function BcodeComparisonChart({
  rows,
  total,
  periods,
  daily,
  selected,
  onSelect,
  emptyText,
}: {
  rows: ComparisonSku[];
  total: number;
  periods: { label: string; noRecords: boolean }[];
  daily: boolean;
  selected?: string;
  onSelect: (bcode: string) => void;
  emptyText: string;
}) {
  const [metric, setMetric] = useState<NumericKey>("grossKrw");
  const unit =
    metric === "grossKrw" ? "원" : metric === "orderUnits" ? "개" : "건";
  const tone =
    metric === "grossKrw" || metric === "orderUnits"
      ? "bg-teal-700"
      : "bg-rose-700";
  const { series, peak } = useMemo(() => {
    const series = sortedComparisonRows(rows, "", {
      key: metric,
      direction: "descending",
    }).map((sku) => {
      const values = periods.map(({ label, noRecords }) => {
        if (noRecords) return null;
        const bucket = sku.periods.get(label);
        return bucket ? metricValue(bucket, metric) : 0;
      });
      return { sku, values, sum: comparisonValue(sku, metric) };
    });
    const peak = series.reduce(
      (largest, row) =>
        row.values.reduce<number>(
          (maximum, value) => Math.max(maximum, value ?? 0),
          largest,
        ),
      0,
    );
    return { series, peak };
  }, [rows, periods, metric]);
  const maxTotal = series[0]?.sum ?? 0;
  const periodText = daily ? "일별" : "월별";
  const bound = (label: string) =>
    daily ? Number(label.slice(-2)) + "일" : label;
  return (
    <section
      className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
      aria-label="B코드 전체 비교"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-bold">B코드 전체 비교</h2>
          <p aria-live="polite" className="mt-0.5 text-xs text-slate-600">
            전체 {number.format(total)}개 중 {number.format(rows.length)}개 표시
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          비교 지표
          <select
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5"
            value={metric}
            onChange={(e) => setMetric(e.target.value as NumericKey)}
          >
            {metricColumns.map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {series.length ? (
        <div
          className="max-h-[28rem] overflow-y-auto rounded-lg border border-slate-200"
          role="region"
          aria-label="상품별 비교 그래프"
          tabIndex={0}
        >
          <div
            className={
              columns +
              " sticky top-0 z-10 border-b border-slate-200 bg-slate-50 py-2 text-xs font-semibold text-slate-600"
            }
          >
            <span>
              B코드<span className="hidden sm:inline"> · 모델/옵션</span>
            </span>
            <span>
              기간 합계 <span className="font-normal">({unit})</span>
            </span>
            <span>
              {periodText} 추이{" "}
              <span className="block text-[10px] font-normal sm:text-xs">
                {bound(periods[0].label)} ~{" "}
                {bound(periods[periods.length - 1].label)} · 최대{" "}
                {number.format(peak)}
                {unit}
              </span>
            </span>
          </div>
          <ul className="divide-y divide-slate-100">
            {series.map(({ sku, sum, values }) => (
              <li
                key={sku.bcode}
                className={
                  columns +
                  " py-2 " +
                  (selected === sku.bcode ? "bg-teal-50" : "")
                }
              >
                <button
                  type="button"
                  onClick={() => onSelect(sku.bcode)}
                  aria-pressed={selected === sku.bcode}
                  className="min-w-0 rounded text-left hover:underline focus-visible:outline-teal-700"
                >
                  <span className="block text-xs font-bold text-teal-900 sm:text-sm">
                    {sku.bcode}
                  </span>
                  <span
                    className="block break-words text-[11px] text-slate-600 sm:truncate"
                    title={skuLabel(sku)}
                  >
                    {skuLabel(sku)}
                  </span>
                </button>
                <div className="min-w-0">
                  <span className="block text-right text-xs font-semibold tabular-nums">
                    {number.format(sum)}
                    {unit}
                  </span>
                  <div className="mt-1 h-2 rounded-sm bg-slate-100">
                    <div
                      className={"h-full rounded-sm " + tone}
                      style={{
                        width: (maxTotal ? (100 * sum) / maxTotal : 0) + "%",
                      }}
                    />
                  </div>
                </div>
                <div
                  role="img"
                  aria-label={sku.bcode + " " + periodText + " 추이"}
                  className="flex h-8 items-end gap-px border-b border-slate-300 bg-slate-50"
                >
                  {values.map((value, i) => (
                    <div
                      key={periods[i].label}
                      className="flex h-full min-w-0 flex-1 items-end"
                      style={
                        value === null ? { background: missing } : undefined
                      }
                      title={
                        periods[i].label +
                        " · " +
                        (value === null
                          ? "API 기록 없음"
                          : number.format(value) + unit)
                      }
                    >
                      {value !== null && value > 0 && (
                        <span
                          className={"w-full " + tone}
                          style={{ height: (100 * value) / peak + "%" }}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">
          {emptyText}
        </p>
      )}
    </section>
  );
}
