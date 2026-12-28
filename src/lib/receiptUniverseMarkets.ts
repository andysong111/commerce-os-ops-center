import { INTERNAL_PRICE_GROUP_MALLS } from "./internalChinaPriceGroupPolicy";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "./productGroupMarketRegistry";
import { shoplingCatalogMarkets } from "./receiptUniverseMallCatalog";
import { postShoplingXml } from "./shopling/shoplingTlsTransport";
import { parseSimpleXml } from "./shopling/simpleXml";
import type { ShoplingReadConfig } from "./shopling/shoplingReadClient";

export type ReceiptMarket = {
  id: string;
  key: string;
  mall: string;
  account: string;
  code: string;
};
export const receiptLinkMarkets = Array.from(
  new Set([
    ...Object.keys(shoplingCatalogMarkets),
    ...PRODUCT_GROUP_MARKET_REGISTRY.map((m) => m.mallKey),
    ...Object.values(INTERNAL_PRICE_GROUP_MALLS)
      .flat()
      .map((m) => m.mallKey),
  ]),
);
const field = (name: string, value: string) =>
  "<" +
  name +
  "><![CDATA[" +
  value.replaceAll("]]>", "]]]]><![CDATA[>") +
  "]]></" +
  name +
  ">";

export async function readReceiptMarkets(
  config: ShoplingReadConfig,
  keys: string[],
  target?: { mall: string; account: string },
) {
  return readLinkedMarkets(config, keys, receiptLinkMarkets, target);
}

export function readPartnerMarkets(config: ShoplingReadConfig, keys: string[]) {
  if (!keys.length || keys.length > 40 || keys.some(k => !/^[1-9]\d*$/.test(k)))
    throw Error("상품 조회 범위 확인 필요");
  return readLinkedMarkets(config, keys, ["SMALL_00069", "SMALL_00014"]);
}

async function readLinkedMarkets(
  config: ShoplingReadConfig,
  keys: string[],
  malls: string[],
  target?: { mall: string; account: string },
) {
  if (target && (keys.length !== 1 || !PRODUCT_GROUP_MARKET_REGISTRY.some(
    m => m.mallKey === target.mall && m.accountIdLabel === target.account,
  ))) throw Error("등록 연동 조회 범위 확인 필요");
  const targets = keys.flatMap((key) =>
    (target ? [target.mall] : malls).map((m) => field("goods_key", key) + field("mall_key", m)
      + (target ? field("mall_login_id", target.account) : "")),
  );
  const body =
    '<?xml version="1.0" encoding="UTF-8"?><reqst><apiGetMallGoodsCd>' +
    field("login_id", config.loginId) +
    field("company_id", config.companyId) +
    field("api_auth_key", config.authKey) +
    targets.map((t) => "<goodsInfo>" + t + "</goodsInfo>").join("") +
    "</apiGetMallGoodsCd></reqst>";
  const result = await postShoplingXml(
    "https://api.shopling.co.kr/prod/get_mall_goods_cd.phtml?mode=2",
    body,
    {
      headers: { "content-type": "application/xml; charset=utf-8" },
      timeoutMs: target ? 9000 : 30000,
    },
  );
  if (!result.ok) throw Error("샵플링 마켓 계정 조회 실패");
  type Raw = Record<string, string>;
  const root = (
    parseSimpleXml(await result.text()).rspns as {
      apiGetMallGoodsCdRst?: {
        company_id: string;
        login_id: string;
        goodsListRst?: Raw | Raw[];
        fail_cnt: string;
      };
    }
  )?.apiGetMallGoodsCdRst;
  if (
    root?.company_id !== config.companyId ||
    root?.login_id !== config.loginId ||
    Number(root.fail_cnt) !== 0
  )
    throw Error("샵플링 마켓 조회 응답을 확인하세요.");
  const rows = root.goodsListRst ? [root.goodsListRst].flat() : [];
  const seen = new Set<string>(),
    ids = new Set<string>(),
    links: ReceiptMarket[] = [];
  for (const r of rows) {
    if (
      !keys.includes(r.goods_key) ||
      !malls.includes(r.mall_key) ||
      (target && (r.mall_key !== target.mall || (r.mall_login_id && r.mall_login_id !== target.account))) ||
      r.code !== "000"
    )
      throw Error("조회한 상품·마켓과 응답이 다릅니다.");
    seen.add(r.goods_key + "|" + r.mall_key);
    if (!r.link_seq && !r.mall_goods_cd && (!r.mall_login_id || target)) continue;
    if (!/^\d+$/.test(r.link_seq) || !r.mall_login_id || ids.has(r.link_seq))
      throw Error("샵플링 연동번호 또는 계정 확인 필요");
    ids.add(r.link_seq);
    links.push({
      id: r.link_seq,
      key: r.goods_key,
      mall: r.mall_key,
      account: r.mall_login_id,
      code: r.mall_goods_cd,
    });
  }
  if (seen.size !== targets.length)
    throw Error("샵플링 마켓 응답에 대상 행이 누락됐습니다.");
  return links;
}
