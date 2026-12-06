import { normalizeShoplingBcode } from "./shopling/shoplingBcodeIndexCore.ts";

import { withdrawnReceiptGroup } from "./receiptMarketUsage.ts";

export function inactiveReceiptListing(hit: {group:string; parent:string; retirement?:true}) {
  return hit.retirement === true || ["E","Z"].includes(hit.parent) || withdrawnReceiptGroup(hit.group) !== null;
}

export type ReceiptIdentity = {
  barcode: string;
  goodsKey: string;
  optionId: string;
};
export type CatalogHit = ReceiptIdentity & {
  proof: "option" | "partner" | "model";
  parent: string;
  option: string;
  group: string;
  optionName?: string;
  retirement?: true;
};
export type ReceiptIssue = ReceiptIdentity & { reason: string };
export function receiptCatalogIdentity(hit:CatalogHit){
  return JSON.stringify([hit.barcode,hit.goodsKey,hit.optionId,hit.proof,hit.parent,hit.option,hit.group,!!hit.retirement]);
}
const key = (v: ReceiptIdentity) =>
  JSON.stringify([v.barcode, v.goodsKey, v.optionId]);

/** Partner aliases are discovery leads. Only the exact option location proves an option identity. */
export function receiptCatalogHits(
  codes: Iterable<string>,
  variants: Record<string, unknown>[],
  models: ReadonlyMap<string, string[]> = new Map(),
) {
  const scope = new Set(codes);
  const hits: CatalogHit[] = [];
  for (const row of variants) {
    const barcode = normalizeShoplingBcode(row.optPtnOptCd);
    const partner = normalizeShoplingBcode(row.ptn_goods_cd).replace(
      /^(B[A-Z]{2}\d+-\d+)[A-Z]$/,
      "$1",
    );
    const goodsKey = String(row.goods_key ?? "");
    if (!/^\d+$/.test(goodsKey))
      throw Error("등록일 조회 결과에 상품번호가 없습니다.");
    const retirement = withdrawnReceiptGroup(row.prod_group) !== null ||
      /^(?:실재고\s*)?도매\s*5(?:번)?(?:\s*\(도매꾹\s*땡처리\))?$/.test(
        String(row.prod_group ?? "").trim(),
      );
    const item = {
      goodsKey,
      optionId: String(row.optId ?? ""),
      parent: String(row.sale_status ?? ""),
      option: String(row.optStatus ?? ""),
      group: String(row.prod_group ?? ""),
      ...(typeof row.optionName === "string" ? {optionName:row.optionName} : {}),
      ...(retirement ? { retirement: true as const } : {}),
    };
    if (scope.has(barcode)) hits.push({ ...item, barcode, proof: "option" });
    // A product-level alias is shared by all its options. Never assign a sibling by that alias.
    else if (scope.has(partner))
      hits.push({ ...item, barcode: partner, proof: "partner" });
    else if (!/^B[A-Z]{2}\d+-\d+$/.test(barcode)) {
      for (const owner of models.get(
        String(row.model_no ?? "")
          .trim()
          .toUpperCase(),
      ) ?? [])
        if (scope.has(owner))
          hits.push({ ...item, barcode: owner, proof: "model" });
    }
  }
  return hits;
}

export function reconcileReceiptUniverse(
  codes: string[],
  catalog: CatalogHit[],
  candidates: ReceiptIdentity[],
) {
  const scope = new Set(codes);
  const planned = new Set(candidates.map(key));
  const found = new Set<string>();
  const provenOwners = new Set(
    catalog
      .filter((h) => h.proof === "option" && !inactiveReceiptListing(h))
      .map((h) => JSON.stringify([h.goodsKey, h.barcode])),
  );
  const active = new Set<string>();
  const issues: ReceiptIssue[] = [];
  for (const hit of catalog) {
    if (!scope.has(hit.barcode))
      throw Error("다른 입고 차시의 상품이 포함됐습니다.");
    if (inactiveReceiptListing(hit)) continue;
    if (
      hit.proof === "partner" &&
      provenOwners.has(JSON.stringify([hit.goodsKey, hit.barcode]))
    )
      continue;
    found.add(key(hit));
    active.add(hit.barcode);
    if (hit.proof !== "option" || !hit.optionId)
      issues.push({ ...hit, reason: "입고 옵션 연결 확인" });
    else if (!planned.has(key(hit)))
      issues.push({ ...hit, reason: "가격 후보에서 상품·옵션 누락" });
  }
  for (const item of candidates) {
    if (scope.has(item.barcode) && !found.has(key(item)))
      issues.push({ ...item, reason: "가격 후보와 등록 원장 연결 불일치" });
  }
  for (const barcode of scope)
    if (!active.has(barcode))
      issues.push({
        barcode,
        goodsKey: "",
        optionId: "",
        reason: "입고 후 활성 연동 상품 미발견",
      });
  return issues;
}

export type AuditObservation = {
  parentReceipt?: string;
  priceReceipt?: string;
  optionReceipt?: string;
  savedPrice?: number | null;
  marketPrice?: number | null;
  target?: number | null;
  cost?: number | null;
  fixed?: boolean;
  multi?: boolean;
  retired?: boolean;
};
export function receiptAuditReasons(row: AuditObservation) {
  const reasons: string[] = [];
  if (row.retired) return ["삭제 인계"];
  const check = (name: string, value?: string) => {
    if (value === "거절") reasons.push(name + " 거절");
    else if (value !== "성공") reasons.push(name + " 송신 증빙 없음");
  };
  check("판매중", row.parentReceipt);
  if (row.multi !== false) check("옵션", row.optionReceipt);
  if (row.fixed) return [...reasons, "고정 판매가 유지"];
  check("가격", row.priceReceipt);
  if (row.target == null) reasons.push("정책가 확정 필요");
  else if (row.savedPrice == null) reasons.push("저장가 미확인");
  else if (row.savedPrice !== row.target)
    reasons.push(row.savedPrice < row.target ? "인상 필요" : "인하 필요");
  if (row.marketPrice == null) reasons.push("마켓 표시가 미확인");
  else if (row.target != null && row.marketPrice !== row.target)
    reasons.push("마켓 표시가 차이");
  if (
    row.marketPrice != null &&
    row.cost != null &&
    row.cost > 0 &&
    row.marketPrice < 2 * row.cost
  )
    reasons.push("개당 원가 2배 미달");
  return reasons;
}
