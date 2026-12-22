import { registrationMarket, registrationTargets } from "./shoplingRegistrationCoverage";
import { readReceiptMarkets } from "./receiptUniverseMarkets";
import { ShoplingReadClient, shoplingReadConfigFromEnv } from "./shopling/shoplingReadClient";

type Group = keyof typeof registrationTargets;
type Claim = { goodsKey: string; profile: string; productGroupKey: string; ptnGoodsCd: string; registryVerified?: boolean };
type Report = { outcome: string; reasonCode: string; message: string };

export function registrationReader() {
  // Use only the pre-verified dedicated account of the existing Shopling tenant.
  const config = shoplingReadConfigFromEnv({
    SHOPLING_LOGIN_ID: "andy8013",
    SHOPLING_COMPANY_ID: process.env.SHOPLING_COMPANY_ID,
    SHOPLING_API_AUTH_KEY: process.env.SHOPLING_API_AUTH_KEY,
  });
  return {
    links: (goods: string, mall: string, account: string) =>
      readReceiptMarkets(config, [goods], { mall, account }),
    async products(goods: string): Promise<Record<string,unknown>[]> {
      const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0,10);
      return new ShoplingReadClient(config).read("products", { start: today, end: today }, {
        productIds: [goods], verifyProductList: true, includeCategoryPath: true,
      });
    },
  };
}

export async function reviewMarketReport(task: Claim, report: Report, reader = registrationReader) {
  const group = task.productGroupKey;
  if (!Object.hasOwn(registrationTargets, group) || !["sent", "already_registered"].includes(report.outcome)) return null;
  const market = registrationMarket(group as Group);
  const goodsKey = task.goodsKey;
  const partner = task.ptnGoodsCd;
  const base = { group, partner, goodsKey, mall:market.mallKey, originalOutcome:report.outcome,
    originalReason: report.reasonCode, originalMessage: report.message };
  const hold = (hint:string) => ({
    outcome: "confirm_needed", reasonCode: "registration_link_check",
    message: market.marketName + " " + hint + ". 원래 접수를 확인하고 재전송하지 마세요.",
    review: { ...base, state: "link_check" },
  });
  if (!/^\d{5,9}$/.test(goodsKey) || task.profile !== market.profile ||
      !partner.startsWith(market.prefix + "_") || partner.length <= market.prefix.length + 1) return hold("상품그룹 불일치");
  try {
    const api = reader();
    const links = await api.links(goodsKey,market.mallKey,market.accountIdLabel);
    if (links.length !== 1) return hold("연동 " + links.length + "건");
    const [link] = links;
    if (link.key !== goodsKey || link.account !== market.accountIdLabel || link.mall !== market.mallKey ||
        !/^[1-9]\d*$/.test(link.id) || !link.code ||
        !(group === "wholesale1" ? /^(?:CH)?[1-9]\d{0,19}$/ : /^[1-9]\d{0,29}$/).test(link.code))
      return hold("연동번호 또는 마켓 상품번호 확인 필요");
    const identity = { ...base, linkId:link.id, marketProduct:link.code };
    if (group === "retail1") return { ...report, review: { ...identity, state:"verified" } };
    const rows = await api.products(goodsKey);
    const row = rows[0];
    // Shopling returns a blank prod_group even on verified uploads. Only a
    // matching, successful group registry entry can stand in for a blank label.
    const label = String(row?.prod_group ?? "").replace(/\s/g,"");
    if (!row || rows.some(p => p.goods_key !== goodsKey || p.ptn_goods_cd !== partner ||
      p.prod_nm !== row.prod_nm || p.cate_all_nm !== row.cate_all_nm || p.prod_group !== row.prod_group) ||
      !(label ? /^도매1(?:번)?$/.test(label) : task.registryVerified === true) || !row.prod_nm)
      return hold("도매1 원장 확인 필요");
    return {
      ...report, message: ("온채널 등록 연동 확인 · 카테고리 대조 대기 / " + report.message).slice(0,1000),
      review: { ...identity, state:"category_pending", title:String(row.prod_nm).slice(0,255),
        path:String(row.cate_all_nm ?? "").slice(0,300) },
    };
  } catch {
    return hold("샵플링 재조회 미확인");
  }
}
