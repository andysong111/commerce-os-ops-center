import { ShoplingReadClient, shoplingReadConfigFromEnv, parseShoplingReadResponse } from "@/lib/shopling/shoplingReadClient";
import { buildShoplingProductIdLookupXml } from "@/lib/shopling/shoplingCurrentPriceResolver";
import { postShoplingXml } from "@/lib/shopling/shoplingTlsTransport";
import { parseSimpleXml } from "@/lib/shopling/simpleXml";
import { isMonthlyPairedMallWrite, monthlyRecord, monthlyMoney, type MonthlyOptionPriceTarget, type MonthlyPriceWrite } from "@/lib/monthlyPriceCore";

const PRODUCT_WRITE_URL = "https://api.shopling.co.kr/prod/prod_modify_api.phtml?mode=2";
const MALL_WRITE_URL = "https://api.shopling.co.kr/prod/prod_each_mall_modify_api.phtml?mode=2";
const headers = { accept: "application/xml, text/xml", "content-type": "application/xml; charset=utf-8" };
function config() { return shoplingReadConfigFromEnv(process.env); }
function cdata(value: string) { return `<![CDATA[${value.replaceAll("]]>", "]]]]><![CDATA[>")}]]>`; }
export async function repairShoplingSupplierCode(key: string, before: string, after: string) {
  if (!/^\d{5,9}$/.test(key) || !/^[A-Z]{3}\d+-\d+\(\d+\)$/.test(before) ||
      after !== before.replace("(", "_").slice(0, -1)) throw Error("자사상품코드 수정 범위 확인 필요");
  const cfg = config();
  const current = await new ShoplingReadClient(cfg).readProductsByIds([key], {verifyProductList:true});
  if (!current.length || current.some(p => String(p.goods_key) !== key || p.ptn_goods_cd !== before))
    throw Error("자사상품코드 변경 전 원장 불일치");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><reqst><apiProdMdy><login_id>${cdata(cfg.loginId)}</login_id><company_id>${cdata(cfg.companyId)}</company_id><api_auth_key>${cdata(cfg.authKey)}</api_auth_key><goodsInfo><goods_key>${key}</goods_key><ptn_goods_cd>${cdata(after)}</ptn_goods_cd></goodsInfo></apiProdMdy></reqst>`;
  const response = await postShoplingXml(PRODUCT_WRITE_URL, xml, { headers, timeoutMs: 15000 });
  if (!response.ok) throw Error("자사상품코드 저장 결과 재조회 필요");
  assertMonthlyWriteAcknowledgement(await response.text(), key);
}
export async function readMonthlyLiveProduct(goodsKey: string) {
  if (!/^\d{5,9}$/.test(goodsKey)) throw new Error("MONTHLY_PRICE_GOODSKEY_INVALID");
  const cfg = config();
  const xml = buildShoplingProductIdLookupXml(cfg, [goodsKey], "goods_key,ptn_goods_cd,prod_nm,prod_group,org_price,sale_price,list_price,sale_status");
  const result = await postShoplingXml(cfg.productsUrl, xml, { headers, timeoutMs: 15_000 });
  if (!result.ok) throw new Error("MONTHLY_PRICE_SHOPLING_READ_FAILED");
  return parseShoplingReadResponse("products", await result.text()) as Record<string, unknown>[];
}
export function monthlySaleStatus(rows: Record<string, unknown>[]) {
  const statuses = [...new Set(rows.map((row) => String(row.sale_status ?? "").trim().toUpperCase()))];
  if (statuses.length !== 1 || !["B", "C"].includes(statuses[0])) throw new Error("MONTHLY_PRICE_INACTIVE_LISTING");
  return statuses[0] as "B" | "C";
}
export function buildMonthlySaleStatusWriteXml(goodsKey: string, target: "B" | "C", auth: { loginId: string; companyId: string; authKey: string }) {
  if (!/^\d{5,9}$/.test(goodsKey) || !["B", "C"].includes(target)) throw new Error("MONTHLY_PRICE_STATUS_SCOPE_INVALID");
  return `<?xml version="1.0" encoding="UTF-8"?><reqst><apiProdMdy><login_id>${cdata(auth.loginId)}</login_id><company_id>${cdata(auth.companyId)}</company_id><api_auth_key>${cdata(auth.authKey)}</api_auth_key><goodsInfo><goods_key>${goodsKey}</goods_key><sale_status>${target}</sale_status></goodsInfo></apiProdMdy></reqst>`;
}
export async function ensureMonthlyShoplingSaleStatus(goodsKey: string, target: "B" | "C") {
  const beforeRows = await readMonthlyLiveProduct(goodsKey);
  const before = monthlySaleStatus(beforeRows);
  if (before === target) return { before, after: target, changed: false, rows: beforeRows } as const;
  const xml = buildMonthlySaleStatusWriteXml(goodsKey, target, config());
  const result = await postShoplingXml(PRODUCT_WRITE_URL, xml, { headers, timeoutMs: 15_000 });
  if (!result.ok) throw new Error("MONTHLY_PRICE_STATUS_WRITE_UNCERTAIN");
  assertMonthlyWriteAcknowledgement(await result.text(), goodsKey);
  const afterRows = await readMonthlyLiveProduct(goodsKey);
  const after = monthlySaleStatus(afterRows);
  if (after !== target) throw new Error("MONTHLY_PRICE_STATUS_READBACK_MISMATCH");
  return { before, after, changed: true, rows: afterRows } as const;
}
function optionXml(options: MonthlyOptionPriceTarget[], allowDecrease: boolean, salePriceOnly: boolean) {
  if (!options.length) return "";
  const titles = [...new Set(options.map((row) => row.optionTitle))];
  const values = options.map((row) => row.optionValue);
  const barcodes = options.map((row) => row.barcode);
  const optionBarcodes = options.map((row) => row.optionBarcode);
  if (titles.length !== 1 || new Set(values).size !== values.length || new Set(barcodes).size !== barcodes.length || values.some((value) => !value || /[,，]/.test(value)) || barcodes.some((value) => !/^[A-Z]{3}\d+-\d+$/.test(value))) throw new Error("MONTHLY_PRICE_OPTION_WRITE_IDENTITY_INVALID");
  for (const option of options) {
    monthlyMoney(option.beforeAmount, true); monthlyMoney(option.targetAmount, true);
    monthlyMoney(option.beforeFinalSellPrice); monthlyMoney(option.targetFinalSellPrice);
    if (!allowDecrease && option.targetFinalSellPrice < option.beforeFinalSellPrice) throw new Error("MONTHLY_PRICE_OPTION_DECREASE_FORBIDDEN");
  }
  const barcodeTag = optionBarcodes.every(Boolean) && new Set(optionBarcodes).size === optionBarcodes.length
    ? `<optBarcode>${cdata(optionBarcodes.join(","))}</optBarcode>`
    : "";
  const identityFields = salePriceOnly ? "" : `${barcodeTag}<optPtnOptCd>${cdata(barcodes.join(","))}</optPtnOptCd>`;
  return `<options><optList><title>${cdata(titles[0])}</title><value>${cdata(values.join(","))}</value></optList><optAmt>${cdata(options.map((row) => String(row.targetAmount)).join(","))}</optAmt>${identityFields}</options>`;
}
export function buildMonthlyPriceWriteXml(goodsKey: string, write: MonthlyPriceWrite, auth: { loginId: string; companyId: string; authKey: string }, allowDecrease = false, salePriceOnly = false) {
  if (!/^\d{5,9}$/.test(goodsKey) || (write.mallKey && !/^SMALL_\d{5}$/.test(write.mallKey))) throw new Error("MONTHLY_PRICE_WRITE_SCOPE_INVALID");
  monthlyMoney(write.before.sellPrice, Boolean(write.mallKey));
  monthlyMoney(write.target.sellPrice);
  for (const values of [write.before, write.target]) { monthlyMoney(values.purchasePrice, true); monthlyMoney(values.consumerPrice, true); }
  if (isMonthlyPairedMallWrite(write)) {
    if ((!allowDecrease && write.target.sellPrice < write.before.sellPrice) ||
        (write.target.sellPrice === write.before.sellPrice && write.target.consumerPrice === write.before.consumerPrice)) throw new Error("MONTHLY_PRICE_WRITE_POLICY_VIOLATION");
    return `<?xml version="1.0" encoding="UTF-8"?><reqst><apiProdEachMdy><login_id>${cdata(auth.loginId)}</login_id><company_id>${cdata(auth.companyId)}</company_id><api_auth_key>${cdata(auth.authKey)}</api_auth_key><goodsInfo><mall_key>${write.mallKey}</mall_key><goods_key>${goodsKey}</goods_key><sale_price>${write.target.sellPrice}</sale_price><list_price>${write.target.consumerPrice}</list_price></goodsInfo></apiProdEachMdy></reqst>`;
  }
  const optionChanged = (write.options ?? []).some((row) => row.targetAmount !== row.beforeAmount);
  if ((!allowDecrease && write.target.sellPrice < write.before.sellPrice) || (write.target.sellPrice === write.before.sellPrice && !optionChanged) || write.target.purchasePrice !== write.before.purchasePrice || write.target.consumerPrice !== write.before.consumerPrice || (write.mallKey && write.options?.length)) throw new Error("MONTHLY_PRICE_WRITE_POLICY_VIOLATION");
  const tag = write.mallKey ? "apiProdEachMdy" : "apiProdMdy";
  const options = !write.mallKey && optionChanged ? optionXml(write.options ?? [], allowDecrease, salePriceOnly) : "";
  return `<?xml version="1.0" encoding="UTF-8"?><reqst><${tag}><login_id>${cdata(auth.loginId)}</login_id><company_id>${cdata(auth.companyId)}</company_id><api_auth_key>${cdata(auth.authKey)}</api_auth_key><goodsInfo>${write.mallKey ? `<mall_key>${write.mallKey}</mall_key>` : ""}<goods_key>${goodsKey}</goods_key><sale_price>${write.target.sellPrice}</sale_price>${salePriceOnly ? "" : `<org_price>${write.target.purchasePrice}</org_price><list_price>${write.target.consumerPrice}</list_price>`}${options}</goodsInfo></${tag}></reqst>`;
}
export function assertMonthlyWriteAcknowledgement(body: string, goodsKey: string) {
  const parsed = parseSimpleXml(body);
  const queue: unknown[] = [parsed], results: Record<string, unknown>[] = [];
  while (queue.length) {
    const node = queue.shift();
    if (Array.isArray(node)) { queue.push(...node); continue; }
    for (const [key, value] of Object.entries(monthlyRecord(node))) {
      if (key === "goodsRst") results.push(...(Array.isArray(value) ? value : [value]).map(monthlyRecord));
      else if (typeof value === "object") queue.push(value);
    }
  }
  if (results.length !== 1 || String(results[0].code) !== "000" || (results[0].goods_key && String(results[0].goods_key) !== goodsKey)) throw new Error("MONTHLY_PRICE_WRITE_ACK_UNVERIFIED");
}
export async function writeMonthlyShoplingPrice(goodsKey: string, write: MonthlyPriceWrite, allowDecrease = false, salePriceOnly = false) {
  const xml = buildMonthlyPriceWriteXml(goodsKey, write, config(), allowDecrease, salePriceOnly);
  const result = await postShoplingXml(write.mallKey ? MALL_WRITE_URL : PRODUCT_WRITE_URL, xml, { headers, timeoutMs: 15_000 });
  if (!result.ok) throw new Error("MONTHLY_PRICE_WRITE_UNCERTAIN");
  assertMonthlyWriteAcknowledgement(await result.text(), goodsKey);
}
