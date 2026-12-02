import {
  claimCount,
  emptyMetrics,
  sumMetrics,
  type AnalyticsMonth,
  type BcodeProductLabel,
  type Metrics,
} from "@/lib/bcodeSalesClaims";

export const identityColumns = [
  ["bcode", "B코드"],
  ["modelName", "모델명"],
  ["optionName", "옵션명"],
] as const;
export const metricColumns = [
  ["grossKrw", "주문매출(원)"],
  ["orderUnits", "판매수량"],
  ["claimTotal", "클레임 합계"],
  ["returns", "반품"],
  ["cancellations", "취소"],
  ["exchanges", "교환"],
  ["other", "기타"],
] as const;
export type NumericKey = (typeof metricColumns)[number][0];
export type SortKey = (typeof identityColumns)[number][0] | NumericKey;
export type ComparisonSort = {
  key: SortKey;
  direction: "ascending" | "descending";
};
export type ComparisonSku = {
  bcode: string;
  label?: BcodeProductLabel;
  metrics: Metrics;
  periods: Map<string, Metrics>;
  peakMonthlyGrossKrw: number;
};
const collator = new Intl.Collator("ko", {
  numeric: true,
  sensitivity: "base",
});

export function nextComparisonSort(
  sort: ComparisonSort,
  key: SortKey,
): ComparisonSort {
  const ascending =
    sort.key === key
      ? sort.direction === "descending"
      : identityColumns.some(([column]) => column === key);
  return { key, direction: ascending ? "ascending" : "descending" };
}
export function metricValue(metrics: Metrics, key: NumericKey) {
  return key === "claimTotal" ? claimCount(metrics) : metrics[key];
}
export function comparisonValue(row: ComparisonSku, key: NumericKey) {
  return metricValue(row.metrics, key);
}
export function minimumSalesKrw(input: string): number | null {
  const value = input.trim().replace(/^\.(?=\d)/, "0.");
  if (!value) return 0;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{0,4})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.replaceAll(",", "").split(".");
  const won = Number(whole + fraction.padEnd(4, "0"));
  return Number.isSafeInteger(won) ? won : null;
}
export function comparisonPeriods(reports: AnalyticsMonth[]) {
  return reports.flatMap((report) => {
    const daily = reports.length === 1;
    const count = daily ? Number(report.through.slice(-2)) : 1;
    return Array.from({ length: count }, (_, i) => ({
      label: daily
        ? report.month + "-" + String(i + 1).padStart(2, "0")
        : report.month,
      noRecords: !report.quality.ordersRead && !report.quality.claimsRead,
    }));
  });
}
export function comparisonSkus(reports: AnalyticsMonth[]) {
  const rows = new Map<string, ComparisonSku>();
  const observed = new Map<string, string>();
  for (const report of reports) {
    const monthlySales = new Map<string, number>();
    for (const d of report.days) {
      const row: ComparisonSku = rows.get(d.bcode) ?? {
        bcode: d.bcode,
        metrics: emptyMetrics(),
        periods: new Map(),
        peakMonthlyGrossKrw: 0,
      };
      sumMetrics(row.metrics, d);
      const period = reports.length === 1 ? d.day : report.month;
      const bucket = row.periods.get(period) ?? emptyMetrics();
      row.periods.set(period, sumMetrics(bucket, d));
      monthlySales.set(d.bcode, (monthlySales.get(d.bcode) ?? 0) + d.grossKrw);
      rows.set(d.bcode, row);
    }
    for (const [code, gross] of monthlySales) {
      const row = rows.get(code)!;
      row.peakMonthlyGrossKrw = Math.max(row.peakMonthlyGrossKrw, gross);
    }
    if (!report.productLabelsAsOf) continue;
    for (const code of Object.keys(report.products)) {
      const row = rows.get(code);
      if (row && report.productLabelsAsOf >= (observed.get(code) ?? "")) {
        row.label = report.productLabels?.[code];
        observed.set(code, report.productLabelsAsOf);
      }
    }
  }
  return [...rows.values()];
}
export function sortedComparisonRows(
  rows: ComparisonSku[],
  query: string,
  sort: ComparisonSort,
  minimumKrw = 0,
) {
  const terms = query
    .normalize("NFKC")
    .toLocaleLowerCase("ko")
    .trim()
    .split(/\s+/);
  const sign = sort.direction === "ascending" ? 1 : -1;
  return rows
    .filter((r) => {
      if (minimumKrw > 0 && r.peakMonthlyGrossKrw < minimumKrw) return false;
      const text = [
        r.bcode,
        r.label?.modelNo,
        r.label?.modelName,
        r.label?.optionName,
      ]
        .join(" ")
        .normalize("NFKC")
        .toLocaleLowerCase("ko");
      return terms.every((term) => text.includes(term));
    })
    .sort((a, b) => {
      const key = sort.key;
      let diff: number;
      if (key === "bcode") diff = collator.compare(a.bcode, b.bcode);
      else if (key === "modelName" || key === "optionName") {
        const left = a.label?.[key],
          right = b.label?.[key];
        if (Boolean(left) !== Boolean(right)) return left ? -1 : 1;
        diff = collator.compare(left ?? "", right ?? "");
      } else diff = comparisonValue(a, key) - comparisonValue(b, key);
      return diff * sign || collator.compare(a.bcode, b.bcode);
    });
}
