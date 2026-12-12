import {
  buildInternalMallPriceTargets,
  internalPriceGroupTarget,
  normalizeInternalPriceGroup,
} from "./internalChinaPriceGroupPolicy.ts";
import { PRODUCT_GROUP_MARKET_REGISTRY, receiptMarketAccounts } from "./productGroupMarketRegistry.ts";
import { shoplingCatalogMarkets } from "./receiptUniverseMallCatalog.ts";
import { motifListing, motifName, motifs } from "./receiptMotifPolicy.ts";
import { receiptMarketInUse, unusedReceiptMarketReason } from "./receiptMarketUsage.ts";
import { inactiveReceiptListing, type CatalogHit } from "./receiptUniverseCore.ts";
import type {
  StorefrontLink,
  StorefrontObservation,
} from "./receiptMarketObservation";
import type {
  MonthlyPriceCandidate,
  MonthlyPricePlan,
} from "./monthlyPriceCore";

export type SkuBasis = { cost: number; name: string; optionName: string };
type Basis = {
  barcode: string;
  optionId: string;
  name: string;
  cost: number;
  units: number | null;
  unitPrice: number | null;
  offer: number | null;
  current: number | null;
  available: boolean | null;
  surcharge: number | null;
  targetSurcharge: number | null;
};
export type CorrectionRow = {
  catalogGroup?: string;
  sellerSource?: string;
  sellerHistory?: {optionId:string;barcode:string;observedAt:string;price:number}[];
  sharedAccountPrice?: boolean;
  motifPolicy?: "equal-leaf";
  link: StorefrontLink;
  market: string;
  group: string;
  name: string;
  codes: string[];
  base: number | null;
  pack?: number;
  target: number | null;
  onSale: boolean | null;
  parent: "전환 필요" | "확인 필요" | "일치" | "제외";
  options: "수정 필요" | "확인 필요" | "일치" | "해당 없음" | "제외";
  price:
    "인상 필요" | "인하 필요" | "확인 필요" | "일치" | "현재가 유지" | "제외";
  reason: string;
  details: Basis[];
};
export const correctionFilters = [
  "전체",
  "판매중 전환",
  "옵션 수정",
  "가격 인상",
  "가격 인하",
  "확인 필요",
] as const;
export type CorrectionFilter = (typeof correctionFilters)[number];
export function correctionMatches(r: CorrectionRow, filter: CorrectionFilter) {
  switch (filter) {
    case "판매중 전환":
      return r.parent === "전환 필요";
    case "옵션 수정":
      return r.options === "수정 필요";
    case "가격 인상":
      return r.price === "인상 필요";
    case "가격 인하":
      return r.price === "인하 필요";
    case "확인 필요":
      return (
        [r.parent, r.price, r.options].includes("확인 필요") ||
        (r.price === "인상 필요" && r.target === null)
      );
    default:
      return true;
  }
}
function normal(s: string) {
  return s.normalize("NFKC").replace(/[\s/]/g, "").toLowerCase();
}
export function correctionRow(input: {
  warehouseUnits?: ReadonlyMap<string,number>;
  link: StorefrontLink;
  hits: CatalogHit[];
  multi: boolean;
  inconsistent: boolean;
  observed?: StorefrontObservation;
  deferred: string;
  skus: ReadonlyMap<string, SkuBasis>;
  candidate?: MonthlyPriceCandidate;
  plan?: MonthlyPricePlan;
  fixed: ReadonlySet<string>;
  useSellerNames?: boolean;
  accountPolicy?: string;
}): CorrectionRow {
  const { link, hits, multi, candidate, observed, skus } = input;
  const groups = new Set(hits.map((h) => normalizeInternalPriceGroup(h.group)));
  const catalogGroup = groups.size === 1 ? [...groups][0] : null;
  const group = catalogGroup && input.accountPolicy ? normalizeInternalPriceGroup(input.accountPolicy) : catalogGroup;
  const account = receiptMarketAccounts(link.mall,link.account).find(a => a.productGroup === group);
  const exact = hits.filter((h) => h.proof === "option" && h.optionId);
  const codes = [
    ...new Set(
      exact.length ? exact.map((h) => h.barcode) : hits.map((h) => h.barcode),
    ),
  ].sort();
  const match =
    observed?.state === "observed" &&
    observed.link.id === link.id &&
    observed.link.key === link.key &&
    observed.link.account === link.account &&
    observed.link.code === link.code &&
    observed.link.mall === link.mall
      ? observed
      : undefined;
  const r: CorrectionRow = {
    link,
    market:
      account?.marketName ??
      PRODUCT_GROUP_MARKET_REGISTRY.find((a) => a.mallKey === link.mall)
        ?.marketName ??
      shoplingCatalogMarkets[link.mall] ?? link.mall,
    name:
      codes.map((b) => skus.get(b)?.name).find(Boolean) ||
      candidate?.productName ||
      "",
    group: group ?? hits[0]?.group ?? "",
    ...(catalogGroup && group!==catalogGroup ? {catalogGroup} : {}),
    codes,
    base: match?.base ?? null,
    pack: match?.pack,
    onSale: match?.onSale ?? null,
    target: null,
    parent: "확인 필요",
    options: multi ? "확인 필요" : "해당 없음",
    price: "확인 필요",
    reason: "",
    details: [],
  };
  if (!receiptMarketInUse(link.mall)) {
    return {...r,parent:"제외",options:"제외",price:"제외",reason:unusedReceiptMarketReason};
  }
  if (hits.some(inactiveReceiptListing) && (input.inconsistent || !hits.every(inactiveReceiptListing))) {
    return {...r,reason:"운영·제외 상품 연결 혼재 또는 대조 불일치"};
  }
  if (hits.some(inactiveReceiptListing)) {
    return {
      ...r,
      parent: "제외",
      options: "제외",
      price: "제외",
      reason: "삭제 또는 운영 제외 상품그룹",
    };
  }
  if (
    input.inconsistent ||
    !link.code ||
    !exact.length ||
    new Set(exact.map((h) => h.optionId)).size !== exact.length ||
    new Set(exact.map((h) => h.parent)).size !== 1 ||
    !["B", "C"].includes(exact[0].parent)
  ) {
    return { ...r, reason: "입고 옵션·상품 연결 또는 원장 상태 확인" };
  }
  // A missing receipt or an unreachable storefront never establishes a need to resend.
  if (exact[0].parent === "C") r.parent = "전환 필요";
  else if (match?.onSale === true) r.parent = "일치";
  const fixed =
    codes.some((b) => input.fixed.has(b)) ||
    !!candidate?.options.some((o) => input.fixed.has(o.barcode));
  const plan =
    input.plan?.groupResolution === "EXACT" &&
    input.plan.productGroup === group &&
    input.plan.pricingBasis === "RECEIVED_COST" &&
    input.plan.goodsKey === link.key
      ? input.plan
      : undefined;
  const baseOptions =
    plan?.targets.find((t) => t.kind === "BASE_PRICE")?.options ?? [];
  const confirmedPlan =
    account &&
    plan &&
    candidate &&
    !candidate.reason &&
    baseOptions.length===exact.length &&
    exact.every((h) =>
      baseOptions.some(
        (o) => o.optionId === h.optionId && o.barcode === h.barcode,
      ),
    )
      ? plan
      : undefined;
  const mallTarget = confirmedPlan?.targets.find(
    (t) => t.kind === "MALL_PRICE" && t.mallKey === link.mall,
  )?.target.sellPrice;
  const quotedOptions = match?.options;
  const motif = !!motifListing(link) && !fixed && codes.length===1 && codes[0]==="BAB5-1" &&
    skus.get("BAB5-1")?.optionName==="나뭇잎" && exact.length===motifs.length &&
    quotedOptions?.length===motifs.length && motifs.every(name =>
      exact.filter(h=>motifName(h.optionName)===name).length===1 &&
      quotedOptions.filter(o=>o.name===name && typeof o.available==="boolean" && Number.isSafeInteger(o.surcharge)).length===1);
  const reasons = new Set<string>();
  if (!match) reasons.add(input.deferred || "실판매가 미확인");
  if (r.parent === "확인 필요" && match?.onSale === false)
    reasons.add("마켓 구매 불가 · 원장 판매중");
  if (!account) reasons.add("마켓 계정과 가격 그룹 확인");
  const assigned = new Set<string>();
  const priceFor = (cost: number, units: number) =>
    account && group && Number.isSafeInteger(cost) && cost > 0
      ? (buildInternalMallPriceTargets({
          productGroup: group,
          groupTargetPrice: internalPriceGroupTarget({
            latestCostKrw: cost,
            unitsPerOrder: units,
            productGroup: group,
          }),
        }).find((m) => m.mallKey === link.mall)?.targetPrice ?? null)
      : null;
  let ambiguous = false;
  for (const h of exact) {
    const sku = skus.get(h.barcode);
    const opted =
      candidate?.options.filter(
        (o) => o.optionId === h.optionId && o.barcode === h.barcode,
      ) ?? [];
    const approvedUnits = input.warehouseUnits?.get(h.optionId);
    const existingUnits =
      opted.length === 1 &&
      Number.isSafeInteger(opted[0].unitsPerOrder) &&
      opted[0].unitsPerOrder > 0
        ? opted[0].unitsPerOrder
        : null;
    const units = approvedUnits !== undefined && existingUnits !== null && approvedUnits!==existingUnits ? null : approvedUnits ?? existingUnits;
    if (approvedUnits!==undefined && units===null) reasons.add("기존 가격 계산 수량과 확인된 출고 수량 불일치");
    const planned =
      confirmedPlan &&
      baseOptions.find(
        (o) => o.barcode === h.barcode && o.optionId === h.optionId,
      );
    const names = (motif ? [motifName(h.optionName)] : [sku?.optionName, planned?.optionName, planned?.optionValue, input.useSellerNames ? h.optionName : undefined])
      .filter((v): v is string => !!v)
      .map(normal);
    const offers =
      quotedOptions?.filter((o) => names.includes(normal(o.name))) ?? [];
    const opt = offers.length === 1 ? offers[0] : undefined;
    if (opt && assigned.has(opt.name)) ambiguous = true;
    if (opt) assigned.add(opt.name);
    const cost = sku?.cost ?? 0;
    r.details.push({
      barcode: h.barcode,
      optionId: h.optionId,
      name: opt?.name ?? sku?.optionName ?? "",
      cost,
      units,
      unitPrice: priceFor(cost, 1),
      offer: units ? priceFor(cost, units) : null,
      current:
        r.base === null
          ? null
          : opt
            ? r.base + opt.surcharge
            : !multi && !quotedOptions?.length
              ? r.base
              : null,
      available: opt?.available ?? null,
      surcharge: opt?.surcharge ?? null,
      targetSurcharge: motif ? 0 : planned?.targetAmount ?? null,
    });
  }
  if (reasons.has("기존 가격 계산 수량과 확인된 출고 수량 불일치"))
    return {...r,target:null,price:"확인 필요",reason:"기존 가격 계산 수량과 확인된 출고 수량 불일치"};
  if (ambiguous) {
    for (const d of r.details) {
      d.current = null;
      d.available = null;
      d.surcharge = null;
    }
    reasons.add("마켓 옵션 이름 중복");
  }
  // Rebuild a missing base only when every component and its selling unit can be identified.
  const candidateExact =
    !!account &&
    !!candidate &&
    !candidate.reason &&
    candidate.pricingBasis === "RECEIVED_COST" &&
    (!candidate.productGroup ||
      normalizeInternalPriceGroup(candidate.productGroup) === catalogGroup) &&
    candidate.options.length === exact.length &&
    r.details.every((d) => d.offer !== null);
  let derivedBase: number | null = null;
  if (!fixed && candidateExact && !confirmedPlan) {
    if (!multi && r.details.length === 1) derivedBase = r.details[0].offer;
    else if (
      !ambiguous &&
      quotedOptions?.length === exact.length &&
      assigned.size === exact.length
    ) {
      const groupPrices = r.details.map((d) =>
        internalPriceGroupTarget({
          latestCostKrw: d.cost,
          unitsPerOrder: d.units,
          productGroup: group,
        }),
      );
      const baseGroup = Math.min(...groupPrices),
        baseMall = Math.min(...r.details.map((d) => d.offer!));
      if (
        r.details.every(
          (d, i) => baseMall + groupPrices[i] - baseGroup === d.offer,
        )
      ) {
        derivedBase = baseMall;
        r.details.forEach((d, i) => {
          d.targetSurcharge = groupPrices[i] - baseGroup;
        });
      }
    }
  }
  if (multi) {
    if (
      exact.some((h) => h.option === "C") ||
      r.details.some(
        (d) =>
          (match?.onSale === true && d.available === false) ||
          (!fixed &&
            d.surcharge !== null &&
            d.targetSurcharge !== null &&
            d.surcharge !== d.targetSurcharge),
      )
    )
      r.options = "수정 필요";
    else if (
      exact.every((h) => h.option === "B") &&
      r.details.every(
        (d) =>
          d.available === true &&
          (fixed ||
            (d.targetSurcharge !== null && d.surcharge === d.targetSurcharge)),
      )
    )
      r.options = "일치";
  }
  if (motif && candidateExact && r.details.every(d=>d.offer===r.details[0].offer && d.units===match?.pack)) {
    r.motifPolicy="equal-leaf";
    const leaf = r.details.find(d=>d.name==="나뭇잎")!;
    const status = exact.find(h=>h.optionId===leaf.optionId)?.option;
    r.options = status==="C" || leaf.available===false || r.details.some(d=>d.surcharge!==0)
      ? "수정 필요" : status==="B" && leaf.available===true ? "일치" : "확인 필요";
  }
  if (fixed) {
    r.price = "현재가 유지";
    reasons.add("고정 판매원가 적용");
  } else if (account) {
    r.target = r.motifPolicy ? r.details[0].offer : mallTarget ?? derivedBase;
    const trusted =
      link.mall === "SMALL_00069" &&
      match?.pack !== undefined &&
      r.details.every((d) => d.units === null || d.units === match.pack);
    const sameUnitOffer = match?.pack !== undefined && r.details.length > 0 &&
      r.details.every(d => d.units === match.pack && d.offer !== null);
    if (r.target !== null && r.base === r.target && sameUnitOffer) r.price = "일치";
    else if (r.target !== null && r.base !== null && trusted)
      r.price =
        r.base < r.target
          ? "인상 필요"
          : r.base > r.target
            ? "인하 필요"
            : "일치";
    else if (
      r.target === null &&
      trusted &&
      match?.onSale &&
      r.details.some(
        (d) =>
          d.unitPrice !== null &&
          d.current !== null &&
          d.current < d.unitPrice &&
          (!multi || d.available),
      )
    ) {
      r.price = "인상 필요";
      reasons.add(
        "구매 가능 가격이 개당 정책가 미달 · 기본가와 옵션 추가금 배분 확인",
      );
    } else if (match && r.target !== null && r.base !== r.target)
      reasons.add("할인·판매단위 확인");
    else if (r.target === null) reasons.add("상품 구성·옵션별 가격 근거 확인");
  }
  if (!multi && quotedOptions?.length) {
    const only = r.details.length === 1 ? r.details[0] : undefined;
    if (quotedOptions.length !== 1 || !only || only.surcharge !== 0 || only.available !== true)
      r.options = "확인 필요";
  }
  if (
    !reasons.size &&
    (r.options === "확인 필요" ||
      r.price === "확인 필요" ||
      r.parent === "확인 필요")
  )
    reasons.add("옵션·판매상태 또는 가격 근거 추가 확인");
  r.reason = [...reasons].join(" · ");
  return r;
}
