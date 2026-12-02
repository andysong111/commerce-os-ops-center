import { useId, useState } from "react";
import { claimKinds, type Metrics } from "@/lib/bcodeSalesClaims";
import {
  intervalNames,
  periodCaption,
  shortPeriod,
  type TrendInterval,
  type TrendPeriod,
} from "@/lib/bcodeSalesClaimsComparison";

export const claimColors = {
  returns: "#b45309",
  cancellations: "#be123c",
  exchanges: "#6d28d9",
  other: "#475569",
};
const fmt = new Intl.NumberFormat("ko-KR");
const compact = new Intl.NumberFormat("ko-KR", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function TimeSeriesChart({
  title,
  periods,
  values,
  interval,
  unit,
  claims,
  color = "#0f766e",
}: {
  title: string;
  periods: TrendPeriod[];
  values: number[];
  interval: TrendInterval;
  unit: string;
  claims?: Metrics[];
  color?: string;
}) {
  const [cursor, setCursor] = useState<number | null>(null);
  const pattern = useId();
  const n = periods.length;
  if (!n) return null;
  const current = Math.min(cursor ?? n - 1, n - 1);
  const p = periods[current];
  const W = 1000,
    H = 124;
  // Keep a single point centred and reserve half a slot at either end for columns.
  const x = (i: number) => (W * (i + 0.5)) / n;
  const max = Math.max(0, ...values);
  const magnitude = 10 ** Math.floor(Math.log10(max || 1));
  const ceiling = Math.ceil((max || 1) / magnitude) * magnitude;
  const y = (v: number) => H - (H * v) / ceiling;
  const line = values
    .map((v, i) =>
      periods[i].noRecords
        ? ""
        : (i === 0 || periods[i - 1].noRecords ? "M" : "L") + x(i) + "," + y(v),
    )
    .join(" ");
  const ticks = Array.from(
    new Set(
      Array.from({ length: Math.min(n, 5) }, (_, i) =>
        Math.round((i * (n - 1)) / Math.max(1, Math.min(n, 5) - 1)),
      ),
    ),
  );
  const valueText = p.noRecords
    ? "자료 없음"
    : fmt.format(values[current]) +
      unit +
      (p.partialRecords ? " · 일부 자료 없음" : "");
  const barWidth = Math.min(52, (W / n) * 0.68);
  return (
    <div className="min-w-0" role="group" aria-label={title}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-bold text-slate-800">
          {title}{" "}
          <span className="text-xs font-normal text-slate-500">
            {intervalNames[interval]}
          </span>
        </h3>
        <span className="text-xs tabular-nums text-slate-600">
          {periodCaption(p)} <strong style={{ color }}>{valueText}</strong>
        </span>
      </div>
      <div className="grid grid-cols-[3.6rem_minmax(0,1fr)] gap-x-2 text-[11px] text-slate-500">
        <div className="relative h-32 text-right tabular-nums">
          <span className="absolute top-0 right-0">
            {compact.format(ceiling)}
            {unit}
          </span>
          {ceiling > 1 && (
            <span className="absolute top-1/2 right-0 -translate-y-1/2">
              {compact.format(ceiling / 2)}
            </span>
          )}
          <span className="absolute right-0 bottom-0">0</span>
        </div>
        <div className="relative h-32 border-b border-slate-300 focus-within:outline-2 focus-within:outline-teal-700">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            className="h-full w-full overflow-visible"
            role="img"
            aria-label={title + " 추이"}
          >
            <defs>
              <pattern
                id={pattern}
                width="8"
                height="8"
                patternUnits="userSpaceOnUse"
              >
                <path d="M0 8L8 0" stroke="#cbd5e1" strokeWidth="1" />
              </pattern>
            </defs>
            {[0, H / 2, H].map((h) => (
              <line
                key={h}
                x1="0"
                x2={W}
                y1={h}
                y2={h}
                stroke="#e2e8f0"
                strokeDasharray={h === H ? undefined : "4 4"}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {periods.map((period, i) =>
              period.noRecords || period.partialRecords ? (
                <rect
                  key={period.label}
                  x={(W * i) / n}
                  width={W / n}
                  height={H}
                  fill={`url(#${pattern})`}
                />
              ) : null,
            )}
            {claims ? (
              claims.map((m, i) => {
                if (periods[i].noRecords) return null;
                let sum = 0;
                return (
                  <g key={periods[i].label}>
                    {claimKinds.map((k) => {
                      sum += m[k];
                      return (
                        m[k] > 0 && (
                          <rect
                            key={k}
                            x={x(i) - barWidth / 2}
                            y={y(sum)}
                            width={barWidth}
                            height={(H * m[k]) / ceiling}
                            fill={claimColors[k]}
                          />
                        )
                      );
                    })}
                  </g>
                );
              })
            ) : (
              <>
                <path
                  d={line}
                  fill="none"
                  stroke={color}
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
                {values.map((v, i) =>
                  !periods[i].noRecords &&
                  (n <= 14 ||
                    (periods[i - 1]?.noRecords !== false &&
                      periods[i + 1]?.noRecords !== false)) ? (
                    <path
                      key={i}
                      d={`M${x(i)},${y(v)}h0.01`}
                      stroke={color}
                      strokeWidth="6"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  ) : null,
                )}
              </>
            )}
            <line
              x1={x(current)}
              x2={x(current)}
              y1="0"
              y2={H}
              stroke="#64748b"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {n <= 6 &&
            values.map(
              (v, i) =>
                !periods[i].noRecords &&
                v > 0 && (
                  <span
                    key={periods[i].label}
                    aria-hidden="true"
                    className={
                      "pointer-events-none absolute rounded bg-white/90 px-1 text-[11px] font-semibold whitespace-nowrap tabular-nums " +
                      (n > 3 ? "hidden sm:block" : "")
                    }
                    style={{
                      color,
                      left: (x(i) / W) * 100 + "%",
                      top: Math.max(0, (y(v) / H) * 100) + "%",
                      transform:
                        v / ceiling > 0.83
                          ? "translate(-50%, 4px)"
                          : "translate(-50%, -115%)",
                    }}
                  >
                    {compact.format(v)}
                    {unit}
                  </span>
                ),
            )}
          <input
            type="range"
            min={0}
            max={n - 1}
            value={current}
            aria-label={title + " 조회 구간"}
            aria-valuetext={periodCaption(p) + " " + valueText}
            onChange={(e) => setCursor(Number(e.target.value))}
            onPointerMove={(e) => {
              if (e.pointerType === "mouse") {
                const box = e.currentTarget.getBoundingClientRect();
                setCursor(
                  Math.min(
                    n - 1,
                    Math.max(
                      0,
                      Math.floor(((e.clientX - box.left) / box.width) * n),
                    ),
                  ),
                );
              }
            }}
            className="absolute inset-0 h-full w-full cursor-crosshair opacity-0"
          />
        </div>
        <div />
        <div className="relative mt-1 h-5">
          {ticks.map((i) => (
            <span
              key={i}
              className="absolute whitespace-nowrap tabular-nums"
              style={{
                left:
                  "clamp(1.1rem, " +
                  (x(i) / W) * 100 +
                  "%, calc(100% - 1.1rem))",
                transform: "translateX(-50%)",
              }}
            >
              {shortPeriod(periods[i], interval)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
