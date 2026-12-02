import {
  normalizeShoplingBarcode,
  type ShoplingRawRow,
} from "@/lib/shopling/shoplingNormalize";

export const analyticsSchema = "shopling-bcode-daily-v1";
export const claimKinds = [
  "returns",
  "cancellations",
  "exchanges",
  "other",
] as const;
export type ClaimKind = (typeof claimKinds)[number];
export const claimLabels: Record<ClaimKind, string> = {
  returns: "반품",
  cancellations: "취소",
  exchanges: "교환",
  other: "기타",
};

export function emptyMetrics() {
  return {
    grossKrw: 0,
    orderUnits: 0,
    orderLines: 0,
    unpricedLines: 0,
    returns: 0,
    cancellations: 0,
    exchanges: 0,
    other: 0,
    completedClaims: 0,
  };
}
export type Metrics = ReturnType<typeof emptyMetrics>;
export type DailyFact = Metrics & { day: string; bcode: string };
export type BcodeProductLabel = {
  modelNo: string;
  modelName: string;
  optionName: string;
};
export type AnalyticsMonth = {
  schema: typeof analyticsSchema;
  month: string;
  through: string;
  collectedAt: string;
  quality: {
    ordersRead: number;
    claimsRead: number;
    unmatchedOrders: number;
    unmatchedClaims: number;
    excludedOrderTypes: number;
    invalidOrders: number;
    duplicateOrders: number;
    duplicateClaims: number;
  };
  products: Record<string, string>;
  productLabels?: Record<string, BcodeProductLabel>;
  productLabelsAsOf?: string | null;
  days: DailyFact[];
};

export function sumMetrics(target: Metrics, values: Metrics) {
  for (const key of Object.keys(emptyMetrics()) as (keyof Metrics)[])
    target[key] += values[key];
  return target;
}
export function claimCount(row: Metrics) {
  return row.returns + row.cancellations + row.exchanges + row.other;
}
export function kstDay(date = new Date()) {
  return new Date(date.valueOf() + 9 * 3600_000).toISOString().slice(0, 10);
}
export function monthRange(month: string, today: string) {
  if (
    !/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month) ||
    month > today.slice(0, 7)
  )
    throw new Error("ANALYTICS_MONTH_INVALID");
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { start: month + "-01", end: last < today ? last : today };
}
export function periodMonths(last: string, months: number) {
  const [y, m] = last.split("-").map(Number);
  return Array.from({ length: months }, (_, i) =>
    new Date(Date.UTC(y, m - months + i, 1)).toISOString().slice(0, 7),
  );
}
function text(value: unknown) {
  return String(value ?? "").trim();
}
export function sourceId(value: unknown) {
  const s = text(value);
  return /^\d+$/.test(s) && /[1-9]/.test(s) ? s : "";
}
function exactBcode(value: unknown) {
  const code = normalizeShoplingBarcode(value);
  return /^B[A-Z]{2}\d+-\d+$/.test(code) ? code : "";
}
function integer(value: unknown) {
  const s = text(value);
  return /^\d+$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : null;
}
function uniqueCode(values: string[]) {
  const set = new Set(values.filter(Boolean));
  return set.size === 1 ? [...set][0] : "";
}
type ProductIndex = ReturnType<typeof productIndex>;
function productIndex(rows: ShoplingRawRow[]) {
  const options = new Map<string, Set<string>>();
  const goods = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  function add(map: Map<string, Set<string>>, key: string, bcode: string) {
    const values = map.get(key) ?? new Set<string>();
    values.add(bcode);
    map.set(key, values);
  }
  for (const r of rows) {
    const prod = sourceId(r.goods_key);
    if (!prod) continue;
    const code = uniqueCode([
      exactBcode(r.optPtnOptCd),
      exactBcode(r.optBarcode),
    ]);
    // Keep unresolved options in the set: one known sibling is insufficient.
    add(goods, prod, code);
    if (sourceId(r.optId)) add(options, prod + "/" + sourceId(r.optId), code);
    if (code && !names.has(code))
      names.set(
        code,
        [text(r.prod_nm), text(r.optionName)].filter(Boolean).join(" · "),
      );
  }
  return { options, goods, names };
}
function sole(values?: Set<string>) {
  return values?.size === 1 ? [...values][0] : "";
}
function orderCode(r: ShoplingRawRow, index: ProductIndex) {
  const prod = sourceId(r.prod_id);
  const option = sourceId(r.opt_id);
  const source = [
    exactBcode(r.mall_ptn_opt_cd),
    exactBcode(r.mall_opt_cd),
  ].filter(Boolean);
  const mapping = option
    ? index.options.get(prod + "/" + option)
    : index.goods.get(prod);
  if (mapping && !sole(mapping)) return "";
  return uniqueCode([...source, sole(mapping)]);
}
function kind(value: string): ClaimKind | undefined {
  if (/반품|환불/.test(value)) return "returns";
  if (/교환/.test(value)) return "exchanges";
  if (/취소/.test(value)) return "cancellations";
}
function classify(row: ShoplingRawRow) {
  const source = text(row.mall_claim_tp),
    order = text(row.ord_status),
    process = text(row.claim_status);
  const types = new Set([kind(source), kind(order)].filter(Boolean));
  const category =
    types.size > 1
      ? "other"
      : (kind(source) ?? kind(order) ?? kind(process) ?? "other");
  const completed =
    category !== "other" &&
    [source, order, process].some(
      (s) => kind(s) === category && /완료/.test(s),
    );
  return { category, completed };
}
function dayOf(row: ShoplingRawRow) {
  const raw = text(row.i_dt);
  if (!/^\d{8}(?:\d{6})?$/.test(raw))
    throw new Error("ANALYTICS_SOURCE_DATE_INVALID");
  const day = raw.slice(0, 4) + "-" + raw.slice(4, 6) + "-" + raw.slice(6, 8);
  const date = new Date(day + "T00:00:00Z");
  if (
    !Number.isFinite(date.valueOf()) ||
    date.toISOString().slice(0, 10) !== day
  )
    throw new Error("ANALYTICS_SOURCE_DATE_INVALID");
  return day;
}
function uniqueRows(rows: ShoplingRawRow[], key: string) {
  const seen = new Map<string, ShoplingRawRow>();
  for (const r of rows) {
    const id = sourceId(r[key]);
    if (!id) throw new Error("ANALYTICS_SOURCE_ID_MISSING");
    const previous = seen.get(id);
    if (!previous) seen.set(id, r);
    else if (
      Object.keys({ ...previous, ...r }).some(
        (k) => text(previous[k]) !== text(r[k]),
      )
    ) {
      throw new Error("ANALYTICS_CONFLICTING_SOURCE_ROWS");
    }
  }
  return seen;
}
export function buildAnalyticsMonth(
  range: { start: string; end: string },
  orders: ShoplingRawRow[],
  claims: ShoplingRawRow[],
  products: ShoplingRawRow[],
  olderReferences: ShoplingRawRow[],
  collectedAt: string,
): AnalyticsMonth {
  const month = range.start.slice(0, 7);
  const index = productIndex(products);
  const orderMap = uniqueRows(orders, "ord_no");
  const claimMap = uniqueRows(claims, "claim_key");
  const references = uniqueRows(
    [...olderReferences, ...orderMap.values()],
    "ord_no",
  );
  const days = new Map<string, DailyFact>();
  const names: Record<string, string> = {};
  const quality = {
    ordersRead: orders.length,
    claimsRead: claims.length,
    unmatchedOrders: 0,
    unmatchedClaims: 0,
    excludedOrderTypes: 0,
    invalidOrders: 0,
    duplicateOrders: orders.length - orderMap.size,
    duplicateClaims: claims.length - claimMap.size,
  };
  function fact(day: string, bcode: string, name = "") {
    const key = day + "/" + bcode;
    const row = days.get(key) ?? { ...emptyMetrics(), day, bcode };
    days.set(key, row);
    names[bcode] ||= index.names.get(bcode) || name;
    return row;
  }
  function inRange(r: ShoplingRawRow) {
    const day = dayOf(r);
    if (day < range.start || day > range.end)
      throw new Error("ANALYTICS_SOURCE_RANGE_MISMATCH");
    return day;
  }
  for (const r of orderMap.values()) {
    const day = inRange(r);
    if (text(r.ord_tp) !== "주문") {
      quality.excludedOrderTypes++;
      continue;
    }
    const code = orderCode(r, index);
    if (!code) {
      quality.unmatchedOrders++;
      continue;
    }
    const units = integer(r.mall_ord_cnt);
    if (!units) {
      quality.invalidOrders++;
      continue;
    }
    const f = fact(day, code, text(r.t_prod_nm));
    f.orderLines++;
    f.orderUnits += units;
    const price = integer(r.mall_unit_price);
    if (price === null) f.unpricedLines++;
    else f.grossKrw += price * units;
  }
  for (const r of claimMap.values()) {
    const day = inRange(r);
    const prod = sourceId(r.prod_id);
    const original = references.get(sourceId(r.ord_no));
    const code = original
      ? (!prod || prod === sourceId(original.prod_id)) &&
        orderCode(original, index)
      : sole(index.goods.get(prod));
    if (!code) {
      quality.unmatchedClaims++;
      continue;
    }
    const f = fact(day, code, text(original?.t_prod_nm));
    const { category, completed } = classify(r);
    f[category]++;
    if (completed) f.completedClaims++;
  }
  return {
    schema: analyticsSchema,
    month,
    through: range.end,
    collectedAt,
    quality,
    products: names,
    days: [...days.values()].sort(
      (a, b) => a.day.localeCompare(b.day) || a.bcode.localeCompare(b.bcode),
    ),
  };
}
