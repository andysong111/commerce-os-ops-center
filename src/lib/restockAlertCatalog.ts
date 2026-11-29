import { PRODUCT_GROUP_MARKET_REGISTRY } from "./productGroupMarketRegistry";
import { selectRestockListing } from "./restockAlertListing";
import { normalizeShoplingBcode } from "./shopling/shoplingBcodeIndexCore";
import { shoplingReadConfigFromEnv } from "./shopling/shoplingReadClient";
import { readShoplingStockVariants } from "./shopling/shoplingOptionStatus";
import { postShoplingXml } from "./shopling/shoplingTlsTransport";
import { parseSimpleXml } from "./shopling/simpleXml";

import { RestockInputError } from "./restockAlertCore";

type Row = Record<string, unknown>;
const record = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const field = (name: string, value: string) =>
  "<" +
  name +
  "><![CDATA[" +
  value.replaceAll("]]>", "]]]]><![CDATA[>") +
  "]]></" +
  name +
  ">";
export type RestockProduct = {
  number: string;
  url: string;
  name: string;
  options: string[];
  offer?: import("./restockMarketOffer").MarketOffer;
};
export async function restockCatalog(
  barcode: string,
  selectedUrl: string,
  keys: string[],
  requireSale = true,
): Promise<RestockProduct> {
  const { fetched, rows, ids } = await matchingVariants(barcode, keys);
  const mall = PRODUCT_GROUP_MARKET_REGISTRY.find((m) => m.mallKey === "SMALL_00014")!;
  const links = await marketLinks(ids, mall);
  return selectRestockListing(fetched, rows, links, selectedUrl, requireSale);
}

async function matchingVariants(barcode: string, keys: string[]) {
  if (!keys.length) throw new Error("CATALOG");
  const fetched = await readShoplingStockVariants(keys);
  const rows = fetched.filter(
    (r) =>
      normalizeShoplingBcode(r.partnerOptionCode) === barcode &&
      r.productSaleStatus !== "E" &&
      keys.includes(r.goodsKey),
  );
  if (!rows.length) throw new Error("CATALOG");
  return { fetched, rows, ids: [...new Set(rows.map((row) => row.goodsKey))] };
}

async function marketLinks(ids: string[], mall: (typeof PRODUCT_GROUP_MARKET_REGISTRY)[number]) {
  const config = shoplingReadConfigFromEnv(process.env);
  const infos = ids
    .map(
      (id) =>
        "<goodsInfo>" +
        field("mall_key", mall.mallKey) +
        field("mall_login_id", mall.accountIdLabel) +
        field("goods_key", id) +
        "</goodsInfo>",
    )
    .join("");
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?><reqst><apiGetMallGoodsCd>' +
    field("login_id", config.loginId) +
    field("company_id", config.companyId) +
    field("api_auth_key", config.authKey) +
    infos +
    "</apiGetMallGoodsCd></reqst>";
  const res = await postShoplingXml(
    "https://api.shopling.co.kr/prod/get_mall_goods_cd.phtml?mode=2",
    xml,
    {
      headers: {
        accept: "application/xml",
        "content-type": "application/xml; charset=utf-8",
      },
      timeoutMs: 10000,
    },
  );
  if (!res.ok) throw new Error("CATALOG");
  const root = record(
    record(parseSimpleXml(await res.text()).rspns).apiGetMallGoodsCdRst,
  );
  if (
    String(root.login_id) !== config.loginId ||
    String(root.company_id) !== config.companyId
  )
    throw new Error("CATALOG");
  const links = (
    Array.isArray(root.goodsListRst) ? root.goodsListRst : [root.goodsListRst]
  )
    .map(record)
    .filter(
      (r) =>
        r.mall_key === mall.mallKey &&
        r.mall_login_id === mall.accountIdLabel &&
        r.code === "000" &&
        ids.includes(String(r.goods_key)) &&
        /^[1-9]\d{0,12}$/.test(String(r.mall_goods_cd)),
    );
  return links;
}

export async function verifyDomeggookItem(barcode: string, item: string, keys: string[]) {
  const { ids } = await matchingVariants(barcode, keys);
  const accounts = PRODUCT_GROUP_MARKET_REGISTRY.filter((m) => m.mallKey === "SMALL_00069");
  if (!accounts.length) throw new Error("CATALOG");
  for (let offset = 0; offset < ids.length; offset += 40) {
    const batch = ids.slice(offset, offset + 40);
    const results = await Promise.all(accounts.map((mall) => marketLinks(batch, mall)));
    if (results.some((links) => links.some((r) => String(r.mall_goods_cd) === item))) return;
  }
  throw new RestockInputError(barcode + "에 연결된 도매꾹 상품번호 중 " + item +
    "번이 없습니다. 원래 구매한 상품 링크를 수정하거나 비워 주세요.");
}
