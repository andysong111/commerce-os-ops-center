export type ProductGroupMarketAccount = {
  productGroup: string;
  groupSuffix: string;
  productGroupType: "도매" | "소매" | "기타" | "확인 필요";
  marketName: string;
  mallType: string;
  mallKey: string;
  accountIdLabel: string;
};

const wholesale = "도매" as const;
const retail = "소매" as const;

// 상품업로드 자동 확장 원장.
// Shopling 카테고리 제공으로 시스템화 가능한 몰만 포함하며,
// 카테고리를 수동 입력해야 하는 몰은 의도적으로 상품그룹 자동 확장에서 제외한다.
export const PRODUCT_GROUP_MARKET_REGISTRY: ProductGroupMarketAccount[] = [
  ["도매1","a",wholesale,"카페24(1.9)","종합몰","SMALL_00014","andy801"],
  ["도매1","a",wholesale,"도매꾹","B2B쇼핑몰","SMALL_00069","andy8010"],
  ["도매1","a",wholesale,"오너클랜","B2B쇼핑몰","SMALL_00107","2010022841"],
  ["도매1","a",wholesale,"셀파","B2B쇼핑몰","SMALL_00116","andy8010"],
  ["도매1","a",wholesale,"투비즈온","B2B쇼핑몰","SMALL_00179","andy801"],
  ["도매1","a",wholesale,"온채널","B2B쇼핑몰","SMALL_00177","andy8010@naver.com"],
  ["도매2","b",wholesale,"도매꾹","B2B쇼핑몰","SMALL_00069","buzz1237"],
  ["도매2","b",wholesale,"오너클랜","B2B쇼핑몰","SMALL_00107","2010024263"],
  ["도매2","b",wholesale,"셀파","B2B쇼핑몰","SMALL_00116","andy80101"],
  ["도매3","c",wholesale,"도매꾹","B2B쇼핑몰","SMALL_00069","everysale999"],
  ["도매3","c",wholesale,"오너클랜","B2B쇼핑몰","SMALL_00107","2010026398"],
  ["도매3","c",wholesale,"셀파","B2B쇼핑몰","SMALL_00116","andydome103"],
  ["도매4","d",wholesale,"도매꾹","B2B쇼핑몰","SMALL_00069","andy80101"],
  ["소매1","e",retail,"옥션","오픈마켓","SMALL_00001","andy801"],
  ["소매1","e",retail,"지마켓","오픈마켓","SMALL_00002","andy80101"],
  ["소매1","e",retail,"11번가","오픈마켓","SMALL_00003","andy80101"],
  ["소매1","e",retail,"스마트스토어","오픈마켓","SMALL_00004","andy8010@naver.com"],
  ["소매1","e",retail,"GS SHOP","홈쇼핑","SMALL_00005","1053784"],
  ["소매1","e",retail,"쿠팡","오픈마켓","SMALL_00012","andy801"],
  ["소매1","e",retail,"신세계몰(SSG)","종합몰","SMALL_00019","andy8010@naver.com"],
  ["소매1","e",retail,"카카오톡 스토어","오픈마켓","SMALL_00101","andy8010@navercom 동네일등"],
  ["소매1","e",retail,"에이블리","전문몰","SMALL_00112","andy8010@naver.com"],
  ["소매1","e",retail,"롯데ON","오픈마켓","SMALL_00130","andy801"],
  ["소매1","e",retail,"인큐텐","종합몰","SMALL_00168","andy801"],
  ["소매1","e",retail,"토스쇼핑","종합몰","SMALL_00194","andy8010@naver.com"],
  ["소매2","f",retail,"옥션","오픈마켓","SMALL_00001","andy80101"],
  ["소매2","f",retail,"지마켓","오픈마켓","SMALL_00002","andy80102"],
  ["소매2","f",retail,"11번가","오픈마켓","SMALL_00003","andy80102"],
  ["소매2","f",retail,"쿠팡","오픈마켓","SMALL_00012","andy80101"],
  ["소매2","f",retail,"토스쇼핑","종합몰","SMALL_00194","andy80101@naver.com"],
].map(([productGroup, groupSuffix, productGroupType, marketName, mallType, mallKey, accountIdLabel]) => ({ productGroup, groupSuffix, productGroupType, marketName, mallType, mallKey, accountIdLabel } as ProductGroupMarketAccount));

export const PRODUCT_GROUP_MARKET_MALL_KEYS = [...new Set(PRODUCT_GROUP_MARKET_REGISTRY.map((account) => account.mallKey))];

/** Shopling's linkage API and the original registration worksheet label this one store differently. */
export function receiptMarketAccounts(mall: string, account: string) {
  const label = mall === "SMALL_00101" && account === "andy8010@naver.com 동네일등"
    ? "andy8010@navercom 동네일등" : account;
  return PRODUCT_GROUP_MARKET_REGISTRY.filter(a => a.mallKey === mall && a.accountIdLabel === label);
}

export function getMarketsForProductGroup(productGroup: string): ProductGroupMarketAccount[] {
  return PRODUCT_GROUP_MARKET_REGISTRY.filter((account) => account.productGroup === productGroup.trim());
}

export function getMarketsForGroupSuffix(groupSuffix: string): ProductGroupMarketAccount[] {
  return PRODUCT_GROUP_MARKET_REGISTRY.filter((account) => account.groupSuffix === groupSuffix.trim());
}

export function getShoppingMallIdsForProductGroup(productGroup: string): string[] {
  return getMarketsForProductGroup(productGroup).map((account) => account.mallKey);
}

export const EXPECTED_MALL_TITLE_COUNT = PRODUCT_GROUP_MARKET_REGISTRY.length;

export const SEO_TITLE_GROUP_QUOTAS = {
  도매1: getMarketsForProductGroup("도매1").length,
  도매2: getMarketsForProductGroup("도매2").length,
  도매3: getMarketsForProductGroup("도매3").length,
  도매4: getMarketsForProductGroup("도매4").length,
  소매1: getMarketsForProductGroup("소매1").length,
  소매2: getMarketsForProductGroup("소매2").length,
} as const;

// Issued requests keep their original scope even after a registry change.
// Only newly constructed plans may use today's list of accounts.
export function issuedMallTitleCount(value: unknown): number {
  const count = Number(value);
  if (count === 29 || count === EXPECTED_MALL_TITLE_COUNT) return count;
  throw new Error("기존 상품명 작업의 대상 수가 불명확합니다. 원래 접수를 확인하세요.");
}

export function hasCurrentMallTitleTargets(
  rows: ReadonlyArray<{productGroup: string; mallKey: string; accountIdLabel?: string}>,
) {
  if (rows.length !== EXPECTED_MALL_TITLE_COUNT) return false;
  const remaining = new Map(PRODUCT_GROUP_MARKET_REGISTRY.map(
    (market) => [market.productGroup + ":" + market.mallKey, market.accountIdLabel],
  ));
  return rows.every((row) => {
    const key = row.productGroup + ":" + row.mallKey;
    if (row.accountIdLabel && remaining.get(key) !== row.accountIdLabel) return false;
    return remaining.delete(key);
  }) && remaining.size === 0;
}
