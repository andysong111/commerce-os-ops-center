import { normalizeInternalPriceGroup } from "./internalChinaPriceGroupPolicy.ts";
import { normalizeShoplingBcode } from "./shopling/shoplingBcodeIndexCore.ts";
import {
  MONTHLY_PRICE_MAX,
  monthlyMallPrices,
  monthlyValidateObservation,
} from "./monthlyPriceObservation.ts";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { StorefrontLink } from "./receiptMarketObservation";
import { equalMotifPolicy, motifName } from "./receiptMotifPolicy.ts";
import { receiptMarketInUse } from "./receiptMarketUsage.ts";

export function previewTargets(rows: CorrectionRow[]) {
  const differences = rows.filter(r=>receiptMarketInUse(r.link.mall)).filter(
    (r) => r.price === "인상 필요" || r.price === "인하 필요" ||
      (r.price === "일치" && (r.parent === "전환 필요" || r.options === "수정 필요")),
  );
  const eligible = differences
    .filter(
      (r) =>
        Number.isSafeInteger(r.target) &&
        r.target! > 0 &&
        r.target! * 2 <= MONTHLY_PRICE_MAX,
    )
    .sort(
      (a, b) =>
        a.link.key.localeCompare(b.link.key) ||
        a.link.id.localeCompare(b.link.id),
    );
  return { eligible, pending: differences.length - eligible.length };
}

type ApiRow = Record<string, unknown>;
function amount(value: unknown) {
  const text = String(value ?? "").trim();
  return /^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))
    ? Number(text)
    : null;
}
function status(value: unknown) {
  return value === "B" ? "판매중" : value === "C" ? "품절" : "미확인";
}
export function inspectStoredProduct(
  r: CorrectionRow,
  product: ApiRow[],
  links: StorefrontLink[],
  readError = "",
) {
  const { link } = r;
  const hold = (reason: string) => ({
    reason,
    parent: "미확인",
    options: [] as StoredOption[],
  });
  if (readError) return hold(readError);
  const motif = equalMotifPolicy(r);
  if (!motif && new Set(r.details.map((d) => d.barcode)).size !== r.details.length)
    return hold(
      "같은 입고 B코드에 여러 샵플링 옵션이 연결됨 · 입고한 옵션과 나머지 옵션의 가격 적용 범위 확인 필요",
    );
  const matching = links.filter((l) => l.id === link.id);
  const current = matching[0];
  if (
    matching.length !== 1 ||
    !current ||
    current.key !== link.key ||
    current.mall !== link.mall ||
    current.account !== link.account ||
    current.code !== link.code
  )
    return hold("마켓 상품번호·계정 연동 변경");
  if (
    !product.length ||
    product.some(
      (p) =>
        String(p.goods_key) !== link.key ||
        normalizeInternalPriceGroup(p.prod_group) !== (r.catalogGroup ?? r.group),
    )
  )
    return hold("샵플링 상품·그룹 재확인");
  if (
    !r.details.length ||
    product.length !== r.details.length ||
    new Set(r.details.map((d) => d.optionId)).size !== r.details.length ||
    new Set(product.map((p) => String(p.optId))).size !== product.length
  )
    return hold("샵플링 옵션 구성이 달라 전체 구성 재확인");
  const options: StoredOption[] = [];
  for (const d of r.details) {
    const p = product.find((x) => String(x.optId) === d.optionId);
    if (
      !p ||
      !d.optionId ||
      normalizeShoplingBcode(p.optPtnOptCd) !== d.barcode ||
      (motif && motifName(p.optionName)!==d.name)
    )
      return hold("입고 B코드·옵션번호 연결 재확인");
    if (r.options !== "해당 없음")
      options.push({
        id: d.optionId,
        code: d.barcode,
        name: d.name,
        state: status(p.optStatus),
        ...(motif && d.name!=="나뭇잎" ? { preserveState:true } : {}),
        saved: amount(p.optAmt),
        target: d.targetSurcharge,
      });
  }
  const states = new Set(product.map((p) => status(p.sale_status)));
  const parent = states.size === 1 ? [...states][0] : "미확인";
  if (parent === "미확인") return hold("샵플링 판매상태 변경 또는 확인 불가");
  return { reason: "", parent, options };
}
type StoredOption = {
  preserveState?: boolean;
  id: string;
  code: string;
  name: string;
  state: string;
  saved: number | null;
  target: number | null;
};
export type PreviewItem = {
  link: StorefrontLink;
  name: string;
  market: string;
  target: number;
  base: number | null;
  direction: string;
  group: string;
  stored: ReturnType<typeof inspectStoredProduct>;
};
export function compareSavedPrices(
  item: PreviewItem,
  observation: unknown,
  failure = "",
  now = Date.now(),
) {
  const { link, target, stored } = item;
  let saved: number | null = null,
    consumer: number | null = null;
  let priceIssue = failure || stored.reason;
  const changes: string[] = [],
    issues: string[] = [];
  if (!priceIssue) {
    try {
      const observed = monthlyValidateObservation(observation, link.key, now);
      const prices = monthlyMallPrices(observed, link.mall);
      saved = prices.sellPrice;
      consumer = prices.consumerPrice;
      if (saved !== target) changes.push("쇼핑몰별 판매가");
      if (consumer !== target * 2) changes.push("소비자가");
    } catch {
      priceIssue = "해당 상품·쇼핑몰의 저장 가격을 확인할 수 없음";
    }
  }
  if (priceIssue) issues.push(priceIssue);
  if (!stored.reason) {
    if (stored.parent === "품절") changes.push("상품 판매중");
    if (stored.options.some((o) => !o.preserveState && o.state === "품절"))
      changes.push("입고 옵션 판매중");
    if (
      stored.options.some(
        (o) => o.saved !== null && o.target !== null && o.saved !== o.target,
      )
    )
      changes.push("옵션 추가금");
    if (
      stored.options.some(
        (o) => o.state === "미확인" || o.saved === null || o.target === null,
      )
    )
      issues.push("입고 옵션 상태·추가금 확인 필요");
  } else if (!issues.includes(stored.reason)) issues.push(stored.reason);
  const result = issues.length
    ? "확인 필요"
    : changes.length
      ? "원장 수정 필요"
      : "원장 일치";
  return { ...item, saved, consumer, changes, issues, result };
}
export type PreviewResult = ReturnType<typeof compareSavedPrices>;
