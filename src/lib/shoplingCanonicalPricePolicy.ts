export const SHOPLING_CANONICAL_PRICE_POLICY_VERSION = "2026-08-03-v1";

export const SHOPLING_PRODUCT_GROUP_BY_CHANNEL = {
  도매1: "도매1",
  도매2: "도매2",
  도매3: "도매3",
  도매4: "도매4",
  소매1: "소매1",
  소매2: "소매2",
} as const;

const TRACKER_CHANNELS = [
  ["wholesale1", "도매1"],
  ["wholesale2", "도매2"],
  ["wholesale3", "도매3"],
  ["wholesale4", "도매4"],
  ["retail1", "소매1"],
  ["retail2", "소매2"],
] as const;

const PRODUCT_GROUP_BY_SUFFIX: Record<string, string> = {
  a: "도매1",
  b: "도매2",
  c: "도매3",
  d: "도매4",
  e: "소매1",
  f: "소매2",
};

export type ShoplingCanonicalPriceTargets = {
  goodsKeys: string[];
  groupMap: Record<string, string>;
  goodsKeyGroupJson: string;
  sourceRowCount: number;
  failedRowCount: number;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

function normalized(value: unknown) {
  return text(value).toLowerCase().replace(/[\s-]+/g, "_");
}

function numeric(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function rowSucceeded(row: Record<string, unknown>) {
  const code = normalized(row.code);
  const status = normalized(row.status);
  const success = row.success === true || normalized(row.success) === "true";
  const ok = row.ok === true || normalized(row.ok) === "true";
  return (
    success ||
    ok ||
    code === "000" ||
    code === "ok" ||
    status === "success" ||
    status === "succeeded"
  );
}

function inferProductGroup(row: Record<string, unknown>) {
  const channel = text(row.channel ?? row.channel_label ?? row.product_group);
  if (channel in SHOPLING_PRODUCT_GROUP_BY_CHANNEL) return channel;
  const ptnGoodsCd = text(row.ptn_goods_cd ?? row.ptnGoodsCd).toLowerCase();
  return PRODUCT_GROUP_BY_SUFFIX[ptnGoodsCd.slice(-1)] ?? "";
}

function buildTargets(
  rows: Array<Record<string, unknown>>,
): ShoplingCanonicalPriceTargets {
  const groupMap: Record<string, string> = {};
  const goodsKeys: string[] = [];
  let failedRowCount = 0;

  for (const row of rows) {
    const goodsKey = text(row.goods_key ?? row.goodsKey);
    if (!goodsKey || !/^\d+$/.test(goodsKey) || !rowSucceeded(row)) {
      failedRowCount += 1;
      continue;
    }
    const productGroup = inferProductGroup(row);
    if (!productGroup) {
      failedRowCount += 1;
      continue;
    }
    if (!(goodsKey in groupMap)) goodsKeys.push(goodsKey);
    groupMap[goodsKey] = productGroup;
  }

  return {
    goodsKeys,
    groupMap,
    goodsKeyGroupJson: JSON.stringify(groupMap),
    sourceRowCount: rows.length,
    failedRowCount,
  };
}

export function extractCanonicalPriceTargetsFromUploadResult(
  value: unknown,
): ShoplingCanonicalPriceTargets {
  const root = record(value);
  const summary = record(root.summary);
  const candidateRows = Array.isArray(summary.rows)
    ? summary.rows
    : Array.isArray(summary.goods_keys)
      ? summary.goods_keys
      : Array.isArray(root.rows)
        ? root.rows
        : [];
  return buildTargets(candidateRows.map(record));
}

export function extractCanonicalPriceTargetsFromTrackerItem(
  value: unknown,
): ShoplingCanonicalPriceTargets {
  const item = record(value);
  const products = record(item.shoplingProducts);
  const rows = TRACKER_CHANNELS.map(([key, label]) => {
    const product = record(products[key]);
    return {
      goods_key: product.goodsKey ?? product.goods_key,
      channel: label,
      status: product.status,
      success:
        normalized(product.status) === "success" ||
        normalized(product.status) === "succeeded",
      code: product.code,
      ptn_goods_cd: product.ptnGoodsCd ?? product.ptn_goods_cd,
    };
  });
  return buildTargets(rows);
}

export function verifiedMallPricesFromResult(value: unknown) {
  const rows = record(record(value).summary).rows;
  return Array.isArray(rows) ? rows.map(record).filter(row => row.required === true).map(row => ({
    goodsKey: text(row.goods_key),
    mallKey: text(row.mall_key),
    sale: Number(row.verified_sale_price),
    consumer: Number(row.verified_list_price),
  })) : [];
}

export function isCanonicalPricePolicyResultSuccess(
  value: unknown,
  expected: number | readonly string[],
) {
  const expectedGoodsKeyCount = typeof expected === "number" ? expected : expected.length;
  if (expectedGoodsKeyCount < 1) return false;
  const root = record(value);
  const summary = record(root.summary);
  if (normalized(summary.status ?? root.status) !== "success" || summary.verification_supported !== true) return false;
  const required = numeric(summary.required_update_count);
  if (!Number.isSafeInteger(required) || required < expectedGoodsKeyCount ||
      numeric(summary.api_success_count) !== required || numeric(summary.verified_success_count) !== required) return false;
  if (typeof expected !== "number") {
    if (!Array.isArray(summary.rows)) return false;
    const expectedKeys = new Set(expected);
    const verifiedKeys = new Set<string>();
    const pairs = new Set<string>();
    for (const row of summary.rows.map(record).filter(row => row.required === true)) {
      const key = text(row.goods_key);
      const market = text(row.mall_key);
      const pair = key + "/" + market;
      if (!expectedKeys.has(key) || !/^SMALL_\d{5}$/.test(market) || pairs.has(pair) ||
          row.status !== "success" || (row.final_verification_status ?? row.verification_status) !== "verified") return false;
      verifiedKeys.add(key);
      pairs.add(pair);
    }
    if (pairs.size !== required || verifiedKeys.size !== expectedGoodsKeyCount) return false;
  }

  const failureFields = [
    "fail_count",
    "failed_count",
    "failure_count",
    "blocked_missing_base_price_count",
    "missing_price_count",
    "missing_mall_row_count",
    "mismatch_count",
    "visible_price_unrepaired_count",
    "product_level_price_failed_count",
  ];
  if (failureFields.some((key) => numeric(summary[key]) > 0)) return false;

  const goodsKeyCount = numeric(
    summary.goods_key_count ??
      summary.requested_count ??
      summary.planned_goods_key_count,
  );
  return goodsKeyCount === expectedGoodsKeyCount;
}

export function isCanonicalPricePolicyResultTerminalFailure(value: unknown, expectedGoodsKeyCount?: number | readonly string[]) {
  const root = record(value);
  const summary = record(root.summary);
  const rootStatus = normalized(root.status);
  const phase = normalized(root.phase);
  const summaryStatus = normalized(summary.status);
  if (["error", "failed", "blocked", "partial_failure"].includes(rootStatus)) {
    return true;
  }
  if (["error", "failed", "blocked", "partial_failure"].includes(summaryStatus)) {
    return true;
  }
  const finalArtifact = phase === "artifact_ready" ||
    (rootStatus === "success" && normalized(root.runStatus) === "completed" && Boolean(root.artifactName));
  return finalArtifact && Boolean(summaryStatus) &&
    (summaryStatus !== "success" || (expectedGoodsKeyCount !== undefined && !isCanonicalPricePolicyResultSuccess(value, expectedGoodsKeyCount)));
}

export function canonicalPricePolicyResultMessage(value: unknown, expected?: readonly string[]) {
  const root = record(value);
  const summary = record(root.summary);
  const errors = Array.isArray(summary.errors) ? summary.errors : [];
  const firstError = errors.length > 0 ? record(errors[0]) : {};
  if (normalized(summary.status) === "success" && !isCanonicalPricePolicyResultSuccess(value, expected ?? numeric(summary.goods_key_count))) {
    return "쇼핑몰별 저장가를 다시 조회한 결과가 부족합니다. 상품별 판매가와 소비자가를 확인하세요.";
  }
  return (
    text(root.message) ||
    text(firstError.error ?? firstError.msg ?? firstError.message) ||
    text(summary.status) ||
    "중앙 가격정책 결과를 확인하세요."
  );
}
