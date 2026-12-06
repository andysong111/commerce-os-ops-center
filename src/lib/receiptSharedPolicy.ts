import { PRODUCT_GROUP_MARKET_REGISTRY } from "./productGroupMarketRegistry.ts";
import type { StorefrontLink, StorefrontObservation } from "./receiptMarketObservation";
import type { CorrectionRow } from "./receiptUniverseCorrections";

export const sharedPolicyHold = "저장가를 공유하는 다른 마켓 계정의 정책가 확인 필요";
export const supplierCodeHold = "도매꾹 공급사상품코드 허용 문자·길이 확인 필요 · 주문 연결용 자사상품코드 변경 전 보류";
export const optionRangeHold = "도매꾹 옵션 추가금 허용범위 초과 · 기본가와 옵션별 구매가 배분 확인 필요";

export type RecoveryMode = "held" | "wholesale4" | "silverMinimum" | "supplier" | "supplierReadback" | "split" | "splitFloor" | "remaining";
export function wholesaleFourTarget(row: CorrectionRow) {
  return row.group === "도매4" && row.link.mall === "SMALL_00069" && row.link.account === "andy80101";
}
export function retiringDomeAccount(link: StorefrontLink) {
  return link.mall === "SMALL_00069" && link.account === "sns@276588";
}
export async function sharedPolicyScope(row: CorrectionRow, links: StorefrontLink[],
  observe: (link: StorefrontLink) => Promise<StorefrontObservation>) {
  const { link } = row;
  const peers = links.filter(l => l.key === link.key && l.mall === link.mall);
  const groupAccounts = PRODUCT_GROUP_MARKET_REGISTRY.filter(a =>
    a.mallKey === link.mall && a.accountIdLabel === link.account);
  if (retiringDomeAccount(link) || link.mall !== "SMALL_00069" || groupAccounts.length !== 1 ||
      groupAccounts[0].productGroup !== row.group || !row.target ||
      !peers.some(l => l.id === link.id && l.code === link.code && l.account === link.account) ||
      new Set(peers.map(l => l.code)).size !== peers.length ||
      peers.some(l => !/^\d+$/.test(l.code) || (l.account !== link.account && !(wholesaleFourTarget(row) && retiringDomeAccount(l)))))
    return false;
  for (const peer of peers.filter(l => l.id !== link.id)) {
    const o = await observe(peer);
    if (o.state !== "unavailable" || !o.notPurchasable ||
        o.link.code !== peer.code || o.link.id !== peer.id ||
        o.link.account !== peer.account || o.link.key !== link.key || o.link.mall !== link.mall) return false;
  }
  return true;
}

// 도매꾹 setItemBatch 4.1, 상품등록 항목 "공급사상품코드". 빈 값은 선택 사항이다.
export function domeSupplierCodeIssue(row: CorrectionRow, products: Record<string, unknown>[]) {
  if (row.link.mall !== "SMALL_00069") return "";
  const invalid = products.some(p => {
    const code = String(p.ptn_goods_cd ?? "");
    return /[^가-힣A-Za-z0-9,_-]/u.test(code) ||
      [...code].reduce((bytes, char) => bytes + (char.charCodeAt(0) > 127 ? 2 : 1), 0) > 60;
  });
  return invalid ? supplierCodeHold : "";
}

export function domePriceConstraint(row: CorrectionRow, market: StorefrontObservation) {
  if (row.link.mall !== "SMALL_00069" || !row.target) return "";
  if (market.minimumQuantity && row.pack === 1 && row.target * market.minimumQuantity < 5000)
    return `도매꾹 최소판매금액 5,000원 미달 · ${row.target}원 × ${market.minimumQuantity}개 · 최소주문수량 또는 정책가 확인 필요`;
  const base = row.target;
  if (row.details.some(d => d.targetSurcharge != null && (d.targetSurcharge <= -base || d.targetSurcharge > base)))
    return optionRangeHold;
  return "";
}
