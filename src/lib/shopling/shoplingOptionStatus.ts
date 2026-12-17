import { parseSimpleXml } from "@/lib/shopling/simpleXml";
import {
  shoplingReadConfigFromEnv,
  type ShoplingReadConfig,
} from "@/lib/shopling/shoplingReadClient";
import { postShoplingXml } from "@/lib/shopling/shoplingTlsTransport";

export type ShoplingOptionDesiredStatus = "SOLD_OUT" | "ON_SALE";

type RawObject = Record<string, unknown>;

type OptionSelection = {
  title: string;
  value: string;
};

export type ShoplingOptionVariant = {
  goodsKey: string;
  partnerGoodsCode: string;
  productName: string;
  productSaleStatus: string;
  selection: OptionSelection[];
  optionId: string;
  optionStatus: string;
  optionQuantity: string;
  optionAdjustment?: number;
  partnerOptionCode: string;
};

export type ShoplingBcodeGoodsKeyInspection = ShoplingOptionVariant & {
  goodsOptionCount: number;
  siblings: ShoplingOptionVariant[];
};

export type ShoplingOptionStatusApplyResult = {
  matchedGoodsKey: string;
  barcode: string;
  desiredStatus: ShoplingOptionDesiredStatus;
  targetStatusCode: "B" | "C";
  statusBefore: "B" | "C";
  statusAfter: "B" | "C";
  optionQuantity: string;
  optionQuantityAfter: string;
  optionId: string;
  mutated: boolean;
  modifyCode: string;
  successCount: number;
  failCount: number;
  verifiedAt: string;
};

const DEFAULT_MODIFY_URL =
  "https://api.shopling.co.kr/prod/prod_modify_api.phtml?mode=2";
const MAX_GOODS_KEYS = 40;

function object(value: unknown): RawObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RawObject)
    : undefined;
}

function objects(value: unknown): RawObject[] {
  if (Array.isArray(value)) {
    return value.map(object).filter(Boolean) as RawObject[];
  }
  const row = object(value);
  return row ? [row] : [];
}

function scalar(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (["string", "number", "boolean"].includes(typeof value)) {
    return String(value).trim();
  }
  const row = object(value);
  if (!row) return "";
  return scalar(row["#text"] ?? row.__cdata ?? row.cdata);
}

function splitCsv(value: unknown) {
  const text = scalar(value);
  return text ? text.split(",").map((item) => item.trim()) : [];
}

function cdata(value: string) {
  return `<![CDATA[${String(value).replaceAll("]]>", "]]]]><![CDATA[>")}]]>`;
}

function compactXml(lines: string[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>${lines.join("")}`;
}

function normalizeBarcode(value: string) {
  return String(value ?? "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\s+/g, "");
}

function normalizeGoodsKeys(values: string[]) {
  return [
    ...new Set(
      (Array.isArray(values) ? values : [])
        .map((value) => String(value ?? "").trim())
        .filter((value) => /^\d+$/.test(value)),
    ),
  ].slice(0, MAX_GOODS_KEYS);
}

function targetStatusCode(desired: ShoplingOptionDesiredStatus): "B" | "C" {
  return desired === "SOLD_OUT" ? "C" : "B";
}

function cartesianSelections(
  dimensions: Array<{ title: string; values: string[] }>,
) {
  if (!dimensions.length) return [] as OptionSelection[][];
  return dimensions.reduce<OptionSelection[][]>(
    (combinations, dimension) =>
      combinations.flatMap((prefix) =>
        dimension.values.map((value) => [
          ...prefix,
          { title: dimension.title, value },
        ]),
      ),
    [[]],
  );
}

function parseProductVariants(body: string) {
  let parsed: RawObject;
  try {
    parsed = parseSimpleXml(body.trim());
  } catch {
    throw new Error("SHOPLING_OPTION_PRODUCTS_INVALID_XML");
  }
  const rspns = object(parsed.rspns ?? parsed);
  const container = object(rspns?.apiProdGather);
  if (!container) throw new Error("SHOPLING_OPTION_PRODUCTS_RESPONSE_ERROR");

  const variants: ShoplingOptionVariant[] = [];
  for (const goods of objects(container.goodsInfo)) {
    const goodsKey = scalar(goods.goods_key);
    if (!/^\d+$/.test(goodsKey)) continue;
    const partnerGoodsCode = scalar(goods.ptn_goods_cd);
    const productName = scalar(goods.prod_nm);
    const productSaleStatus = scalar(goods.sale_status).toUpperCase();
    const options = object(goods.options);
    if (!options) continue;

    const dimensions = objects(options.optList)
      .map((list) => ({
        title: scalar(list.title),
        values: splitCsv(list.value),
      }))
      .filter((dimension) => dimension.title && dimension.values.length);
    const selections = cartesianSelections(dimensions);
    const optionIds = splitCsv(options.optId);
    const statuses = splitCsv(options.optStatus);
    const quantities = splitCsv(options.optQty);
    const amounts = scalar(options.optAmt)
      .split(",")
      .map((v) => v.trim());
    const partnerOptionCodes = splitCsv(options.optPtnOptCd);
    const optionCount = Math.max(
      selections.length,
      optionIds.length,
      statuses.length,
      quantities.length,
      partnerOptionCodes.length,
    );

    if (!optionCount) continue;
    if (selections.length !== optionCount) {
      throw new Error(
        `SHOPLING_OPTION_COMBINATION_COUNT_MISMATCH:${goodsKey}:${selections.length}:${optionCount}`,
      );
    }
    if (
      (optionIds.length !== 0 && optionIds.length !== optionCount) ||
      statuses.length !== optionCount ||
      quantities.length !== optionCount ||
      partnerOptionCodes.length !== optionCount
    ) {
      throw new Error(
        `SHOPLING_OPTION_ARRAY_COUNT_MISMATCH:${goodsKey}:${statuses.length}:${quantities.length}:${partnerOptionCodes.length}:${optionCount}`,
      );
    }

    for (let index = 0; index < optionCount; index += 1) {
      variants.push({
        goodsKey,
        partnerGoodsCode,
        productName,
        productSaleStatus,
        selection: selections[index] ?? [],
        optionId: optionIds[index] ?? "",
        optionStatus: statuses[index] ?? "",
        optionQuantity: quantities[index] ?? "",
        ...(amounts.length === optionCount && /^-?\d+$/.test(amounts[index])
          ? { optionAdjustment: Number(amounts[index]) }
          : {}),
        partnerOptionCode: normalizeBarcode(partnerOptionCodes[index] ?? ""),
      });
    }
  }
  return variants;
}

function buildExactProductReadXml(
  config: Pick<ShoplingReadConfig, "loginId" | "companyId" | "authKey">,
  goodsKeys: string[],
) {
  return compactXml([
    "<reqst><apiProdGather>",
    `<login_id>${cdata(config.loginId)}</login_id>`,
    `<company_id>${cdata(config.companyId)}</company_id>`,
    `<api_auth_key>${cdata(config.authKey)}</api_auth_key>`,
    `<prod_id>${cdata(goodsKeys.join(","))}</prod_id>`,
    `<prod_fields>${cdata("goods_key,ptn_goods_cd,prod_nm,sale_status")}</prod_fields>`,
    "<opt_yn>Y</opt_yn><attri_yn>N</attri_yn>",
    "</apiProdGather></reqst>",
  ]);
}

function buildModifyXml(
  config: Pick<ShoplingReadConfig, "loginId" | "companyId" | "authKey">,
  variant: ShoplingOptionVariant,
  target: "B" | "C",
) {
  return buildExactOptionFieldsXml(config, variant, { status: target });
}

export function buildExactOptionFieldsXml(
  config: Pick<ShoplingReadConfig, "loginId" | "companyId" | "authKey">,
  variant: ShoplingOptionVariant,
  change: { status?: "B" | "C"; amount?: number },
) {
  const { status: target, amount } = change;
  if (!variant.selection.length) {
    throw new Error("SHOPLING_OPTION_SELECTION_REQUIRED");
  }

  return compactXml([
    "<reqst><apiProdMdy>",
    `<login_id>${cdata(config.loginId)}</login_id>`,
    `<company_id>${cdata(config.companyId)}</company_id>`,
    `<api_auth_key>${cdata(config.authKey)}</api_auth_key>`,
    "<goodsInfo>",
    `<goods_key>${cdata(variant.goodsKey)}</goods_key>`,
    "<options>",
    ...variant.selection.map(
      (selection) =>
        `<optList><title>${cdata(selection.title)}</title><value>${cdata(selection.value)}</value></optList>`,
    ),
    ...(target ? [`<optStatus>${target}</optStatus>`] : []),
    ...(amount !== undefined ? [`<optAmt>${amount}</optAmt>`] : []),
    "</options>",
    "</goodsInfo>",
    "</apiProdMdy></reqst>",
  ]);
}

/** Update only the selected combination. Some old goods share one B-code across options. */
export async function correctReceiptOption(
  key: string,
  id: string,
  barcode: string,
  expected: { state: string; amount: number },
  change: { status?: "B"; amount?: number },
  dedicatedDomeBase?: number,
) {
  const config = shoplingReadConfigFromEnv(process.env);
  const rows = await readVariants(config, [key]);
  const matches = rows.filter(
    (r) =>
      r.goodsKey === key &&
      r.optionId === id &&
      r.partnerOptionCode === barcode,
  );
  const row = matches[0];
  if (
    matches.length !== 1 ||
    !row.selection.length ||
    !["B", "C"].includes(row.optionStatus) ||
    row.productSaleStatus !== "B" ||
    row.optionStatus !== expected.state ||
    row.optionAdjustment !== expected.amount ||
    row.selection.some(
      (s) => !s.title || !s.value || /[,，]/.test(s.title + s.value),
    ) ||
    rows.filter(
      (r) => JSON.stringify(r.selection) === JSON.stringify(row.selection),
    ).length !== 1 ||
    (change.amount !== undefined &&
      (!Number.isSafeInteger(change.amount) ||
        (change.amount < 0 && !(Number.isSafeInteger(dedicatedDomeBase) && dedicatedDomeBase! > 0 && change.amount > -dedicatedDomeBase!)) ||
        change.amount > 100000000)) ||
    (change.amount === undefined && change.status === undefined)
  )
    throw Error("입고 옵션의 선택값·원래 상태가 달라졌습니다.");
  const body = await postXml(
    process.env.SHOPLING_PRODUCTS_MODIFY_API_URL?.trim() || DEFAULT_MODIFY_URL,
    buildExactOptionFieldsXml(config, row, change),
    "commerce-os-receipt-correction/1.0",
  );
  parseModifyResponse(body, key);
}

function parseModifyResponse(body: string, goodsKey: string) {
  let parsed: RawObject;
  try {
    parsed = parseSimpleXml(body.trim());
  } catch {
    throw new Error("SHOPLING_OPTION_MODIFY_INVALID_XML");
  }
  const rspns = object(parsed.rspns ?? parsed);
  const container = object(rspns?.apiProdMdyRst);
  if (!container) throw new Error("SHOPLING_OPTION_MODIFY_RESPONSE_ERROR");
  const rows = objects(container.goodsRst);
  const exact = rows.filter((row) => scalar(row.goods_key) === goodsKey);
  if (exact.length !== 1) {
    throw new Error(`SHOPLING_OPTION_MODIFY_RESULT_COUNT:${exact.length}`);
  }
  const code = scalar(exact[0].code);
  const message = scalar(exact[0].msg);
  const successCount = Number(scalar(container.succs_cnt));
  const failCount = Number(scalar(container.fail_cnt));
  if (code !== "000" || successCount !== 1 || failCount !== 0) {
    throw new Error(
      `SHOPLING_OPTION_MODIFY_REJECTED:${code || "NO_CODE"}:${message || "NO_MESSAGE"}:${Number.isFinite(successCount) ? successCount : "NA"}:${Number.isFinite(failCount) ? failCount : "NA"}`,
    );
  }
  return { code, successCount, failCount };
}

async function postXml(url: string, xml: string, userAgent: string) {
  const response = await postShoplingXml(url, xml, {
    headers: {
      accept: "application/xml, text/xml",
      "content-type": "application/xml; charset=utf-8",
      "user-agent": userAgent,
    },
    timeoutMs: 45_000,
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`SHOPLING_OPTION_HTTP_${response.status}`);
  }
  return body;
}

async function readVariants(config: ShoplingReadConfig, goodsKeys: string[]) {
  const xml = buildExactProductReadXml(config, goodsKeys);
  const body = await postXml(
    config.productsUrl,
    xml,
    "commerce-os-shopling-option-read/1.0",
  );
  const rows = parseProductVariants(body);
  if (rows.some((variant) => !goodsKeys.includes(variant.goodsKey))) {
    throw new Error("SHOPLING_OPTION_READ_UNEXPECTED_GOODS_KEY");
  }
  return rows;
}

/** An exact-id gather returns all sibling options, including options without a matching B-code. */
export async function readShoplingStockVariants(goodsKeys: string[]) {
  const config = shoplingReadConfigFromEnv(process.env);
  const rows: ShoplingOptionVariant[] = [];
  for (let offset = 0; offset < goodsKeys.length; offset += MAX_GOODS_KEYS) {
    const keys = goodsKeys.slice(offset, offset + MAX_GOODS_KEYS);
    rows.push(...(await readVariants(config, keys)));
  }
  return rows;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function verifiedReadback(
  config: ShoplingReadConfig,
  goodsKey: string,
  barcode: string,
  expectedStatus: "B" | "C",
  expectedQuantity: string,
) {
  const delays = [0, 400, 1_200];
  let last: ShoplingOptionVariant | null = null;
  for (const delay of delays) {
    if (delay) await sleep(delay);
    const variants = await readVariants(config, [goodsKey]);
    last = exactVariant(variants, barcode);
    if (
      last.optionStatus === expectedStatus &&
      last.optionQuantity === expectedQuantity
    ) {
      return last;
    }
  }
  if (last?.optionQuantity !== expectedQuantity) {
    throw new Error(
      `SHOPLING_OPTION_READBACK_QTY_MISMATCH:${expectedQuantity}:${last?.optionQuantity || "EMPTY"}`,
    );
  }
  throw new Error(
    `SHOPLING_OPTION_READBACK_STATUS_MISMATCH:${expectedStatus}:${last?.optionStatus || "EMPTY"}`,
  );
}

function exactVariant(variants: ShoplingOptionVariant[], barcode: string) {
  const matches = variants.filter(
    (variant) => variant.partnerOptionCode === barcode,
  );
  if (matches.length !== 1) {
    throw new Error(
      `SHOPLING_OPTION_EXACT_MATCH_REQUIRED:${barcode}:${matches.length}`,
    );
  }
  return matches[0];
}

export async function inspectShoplingBcodeOnGoodsKey(input: {
  barcode: string;
  goodsKey: string;
  activeOptionId?: string;
  env?: Record<string, string | undefined>;
}) {
  const barcode = normalizeBarcode(input.barcode);
  const goodsKeys = normalizeGoodsKeys([input.goodsKey]);
  if (!/^B[A-Z]{2}\d+-\d+$/.test(barcode)) {
    throw new Error("SHOPLING_OPTION_BARCODE_INVALID");
  }
  if (goodsKeys.length !== 1)
    throw new Error("SHOPLING_OPTION_GOODS_KEY_REQUIRED");
  const config = shoplingReadConfigFromEnv(input.env ?? process.env);
  const variants = await readVariants(config, goodsKeys);
  // The signed stock plan can select one live pack. Keep every raw row
  // for validation. Option writes still require an unambiguous raw match.
  const active = input.activeOptionId
    ? variants.filter(r => r.optionId === input.activeOptionId || r.optionStatus !== "X")
    : variants;
  const exact = exactVariant(active, barcode);
  if (input.activeOptionId && (active.length !== 1 || exact.optionId !== input.activeOptionId || exact.optionStatus === "X")) {
    throw new Error(`SHOPLING_STOCK_BATCH_PLAN_STALE:${input.goodsKey}`);
  }
  const siblings = variants.filter(
    (variant) => variant.goodsKey === exact.goodsKey,
  );
  const goodsOptionCount = input.activeOptionId ? active.length : siblings.length;
  if (goodsOptionCount < 1) {
    throw new Error(
      `SHOPLING_GOODS_KEY_OPTION_COUNT_INVALID:${exact.goodsKey}:0`,
    );
  }
  return {
    ...exact,
    goodsOptionCount,
    siblings,
  } satisfies ShoplingBcodeGoodsKeyInspection;
}

export async function applyShoplingOptionStatus(input: {
  barcode: string;
  desiredStatus: ShoplingOptionDesiredStatus;
  goodsKeys: string[];
  validateBeforeWrite?: (rows: ShoplingOptionVariant[]) => void;
  env?: Record<string, string | undefined>;
}): Promise<ShoplingOptionStatusApplyResult> {
  const barcode = normalizeBarcode(input.barcode);
  if (!/^B[A-Z]{2}\d+-\d+$/.test(barcode)) {
    throw new Error("SHOPLING_OPTION_BARCODE_INVALID");
  }
  if (!(["SOLD_OUT", "ON_SALE"] as string[]).includes(input.desiredStatus)) {
    throw new Error("SHOPLING_OPTION_DESIRED_STATUS_INVALID");
  }
  const goodsKeys = normalizeGoodsKeys(input.goodsKeys);
  if (!goodsKeys.length) throw new Error("SHOPLING_OPTION_GOODS_KEY_REQUIRED");

  const config = shoplingReadConfigFromEnv(input.env ?? process.env);
  const target = targetStatusCode(input.desiredStatus);
  const beforeVariants = await readVariants(config, goodsKeys);
  const before = exactVariant(beforeVariants, barcode);
  input.validateBeforeWrite?.(beforeVariants);
  if (before.productSaleStatus !== "B" && before.productSaleStatus !== "C") {
    throw new Error(
      `SHOPLING_PRODUCT_STATUS_TRANSITION_BLOCKED:${before.productSaleStatus || "EMPTY"}`,
    );
  }
  if (!(["B", "C"] as string[]).includes(before.optionStatus)) {
    throw new Error(
      `SHOPLING_OPTION_STATUS_TRANSITION_BLOCKED:${before.optionStatus || "EMPTY"}`,
    );
  }

  if (before.optionStatus === target) {
    return {
      matchedGoodsKey: before.goodsKey,
      barcode,
      desiredStatus: input.desiredStatus,
      targetStatusCode: target,
      statusBefore: before.optionStatus as "B" | "C",
      statusAfter: before.optionStatus as "B" | "C",
      optionQuantity: before.optionQuantity,
      optionQuantityAfter: before.optionQuantity,
      optionId: before.optionId,
      mutated: false,
      modifyCode: "NOOP_ALREADY_DESIRED",
      successCount: 0,
      failCount: 0,
      verifiedAt: new Date().toISOString(),
    };
  }

  const modifyUrl =
    (input.env ?? process.env).SHOPLING_PRODUCTS_MODIFY_API_URL?.trim() ||
    DEFAULT_MODIFY_URL;
  const modifyXml = buildModifyXml(config, before, target);
  const modifyBody = await postXml(
    modifyUrl,
    modifyXml,
    "commerce-os-shopling-option-modify/1.0",
  );
  const modified = parseModifyResponse(modifyBody, before.goodsKey);

  const after = await verifiedReadback(
    config,
    before.goodsKey,
    barcode,
    target,
    before.optionQuantity,
  );
  if (after.optionQuantity !== before.optionQuantity) {
    throw new Error(
      `SHOPLING_OPTION_READBACK_QTY_MISMATCH:${before.optionQuantity}:${after.optionQuantity || "EMPTY"}`,
    );
  }

  return {
    matchedGoodsKey: before.goodsKey,
    barcode,
    desiredStatus: input.desiredStatus,
    targetStatusCode: target,
    statusBefore: before.optionStatus as "B" | "C",
    statusAfter: after.optionStatus as "B" | "C",
    optionQuantity: before.optionQuantity,
    optionQuantityAfter: after.optionQuantity,
    optionId: before.optionId,
    mutated: true,
    modifyCode: modified.code,
    successCount: modified.successCount,
    failCount: modified.failCount,
    verifiedAt: new Date().toISOString(),
  };
}
