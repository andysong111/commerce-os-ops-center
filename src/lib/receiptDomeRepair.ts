import type { Outcome } from "./receiptCorrectionExecution";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { StorefrontLink } from "./receiptMarketObservation";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "./productGroupMarketRegistry.ts";
import { optionRangeHold, supplierCodeHold } from "./receiptSharedPolicy.ts";

export function rejectionKind(o: Outcome) {
  if (
    o.result !== "마켓 거절" ||
    o.market !== "도매꾹" ||
    o.account === "sns@276588"
  )
    return;
  const last = o.receipts.at(-1);
  if (
    !last ||
    o.stages.length !== o.receipts.length ||
    last.rows.length !== 1 ||
    last.rows[0].id !== o.id ||
    last.rows[0].outcome !== "failure"
  )
    return;
  const reason = last.rows[0].reason ?? "";
  const stage = o.stages.at(-1);
  if (
    stage &&
    ["parent", "price", "options"].includes(stage) &&
    reason.includes("공급사상품코드 값이 잘못되었습니다")
  )
    return "supplier";
  if (
    (stage === "options" || stage === "price") &&
    reason.includes("주문옵션의 추가금액이 허용구간을 넘습니다")
  )
    return "split";
}

export function domeRecoveryKind(o: Outcome) {
  if (
    o.result === "확인 필요" &&
    o.beforeWrites === true &&
    !o.marketChecked &&
    o.market === "도매꾹" &&
    o.account !== "sns@276588" &&
    !o.stages.length &&
    !o.receipts.length
  ) {
    if (o.reason === supplierCodeHold) return "supplier";
    if (o.reason === optionRangeHold) return "split";
  }
  return rejectionKind(o);
}

export function exactDomeRow(row: CorrectionRow, outcome: Outcome) {
  const l = row.link;
  return (
    l.id === outcome.id &&
    l.key === outcome.key &&
    l.account === outcome.account &&
    l.mall === "SMALL_00069" &&
    /^\d+$/.test(l.code) &&
    row.market === outcome.market &&
    ["도매1", "도매2", "도매3", "도매4"].includes(row.group) &&
    PRODUCT_GROUP_MARKET_REGISTRY.some(
      (a) =>
        a.mallKey === l.mall &&
        a.accountIdLabel === l.account &&
        a.productGroup === row.group,
    )
  );
}

export function dedicatedSourceKey(code: string) {
  if (!code.includes("_DOME_")) return;
  const match = /^[A-Za-z0-9_-]{1,35}_DOME_(\d{5,9})$/.exec(code);
  if (!match || code.indexOf("_DOME_") !== code.lastIndexOf("_DOME_"))
    throw Error("전용 코드의 원본 식별 확인 필요");
  return match[1];
}

export type SupplierChange = { before: string; after: string };
export function supplierReadbackHold(o: Outcome) {
  return (
    o.market === "도매꾹" &&
    o.account !== "sns@276588" &&
    o.result === "확인 필요" &&
    !o.marketChecked &&
    !o.receipts.length &&
    !o.stages.length &&
    o.reason === "저장 시도 후 원장 재조회 불일치 · supplier"
  );
}
export function supplierChange(
  before: string,
  codes: string[],
): SupplierChange {
  const match = /^([A-Z]{3}\d+-\d+)\((\d+)\)$/.exec(before);
  if (
    !match ||
    !codes.length ||
    !codes.every(
      (code) =>
        /^[A-Z]{3}\d+-\d+$/.test(code) &&
        code.split("-")[0] === match[1].split("-")[0],
    ) ||
    before.length > 60
  )
    throw Error("기존 자사상품코드와 입고 B코드 확인 필요");
  return { before, after: match[1] + "_" + match[2] };
}

export function retainedProductCode(
  products: Record<string, unknown>[],
  key: string,
) {
  if (
    !products.length ||
    products.some(
      (p) => String(p.goods_key) !== key || typeof p.ptn_goods_cd !== "string",
    ) ||
    new Set(products.map((p) => p.ptn_goods_cd)).size !== 1
  )
    throw Error("자사상품코드 원장 재조회 필요");
  return String(products[0].ptn_goods_cd);
}

export function checkSupplierOwners(
  key: string,
  change: SupplierChange,
  current: string,
  owners: Record<string, unknown>[],
) {
  if (current !== change.before && current !== change.after)
    throw Error("자사상품코드가 실행 계획과 달라졌습니다.");
  if (
    owners.some(
      (p) => String(p.goods_key) !== key || p.ptn_goods_cd !== change.after,
    ) ||
    (current === change.after) !== owners.length > 0
  )
    throw Error("새 자사상품코드의 소유 상품 재확인 필요");
}

// Keep the six final purchase prices. A ten-won base is used by the group price policy.
export function splitOptionPrices(offers: number[]) {
  if (!offers.length || offers.some((n) => !Number.isSafeInteger(n) || n <= 0))
    throw Error("옵션 정책 구매가 확인 필요");
  const base = Math.min(
    ...offers.filter((offer) => offer * 2 >= Math.max(...offers)),
  );
  const amounts = offers.map((offer) => offer - base);
  if (amounts.some((n) => n <= -base || n > base))
    throw Error("도매꾹 옵션 추가금 범위 확인 필요");
  return { base, amounts };
}

export function negativeOptionRefusal(o: Outcome) {
  if (rejectionKind(o) === "split") return true;
  const last = o.receipts.at(-1)?.rows;
  return (
    o.result === "마켓 거절" &&
    o.market === "도매꾹" &&
    o.account !== "sns@276588" &&
    ["options", "price"].includes(o.stages.at(-1) ?? "") &&
    last?.length === 1 &&
    last[0].id === o.id &&
    last[0].outcome === "failure" &&
    /(?:옵션|추가금).{0,30}(?:음수|마이너스|0원 미만)/.test(
      last[0].reason ?? "",
    )
  );
}
export function floorTapeOptions(row: CorrectionRow): CorrectionRow {
  if (
    !row.name?.includes("줄자") ||
    !row.target ||
    !row.details.some((d) => (d.targetSurcharge ?? 0) < 0) ||
    row.details.some(
      (d) => (d.targetSurcharge ?? 0) < 0 && !/^1(?:미터|m)\s/i.test(d.name),
    )
  )
    throw Error("1m 옵션만 보정할 수 있습니다.");
  const base = row.target;
  return {
    ...row,
    details: row.details.map((d) =>
      (d.targetSurcharge ?? 0) < 0
        ? { ...d, offer: base, targetSurcharge: 0 }
        : d,
    ),
  };
}
export function sameListing(a: StorefrontLink, b: StorefrontLink) {
  return (
    a.id === b.id &&
    a.mall === b.mall &&
    a.account === b.account &&
    a.code === b.code
  );
}
