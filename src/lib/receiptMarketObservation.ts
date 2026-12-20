import { marketProductUrl, readPublicOffer } from "./receiptUniverseMarketOffer.ts";
import { receiptMarketInUse, unusedReceiptMarketReason } from "./receiptMarketUsage.ts";

export type StorefrontLink = {
  id: string;
  key: string;
  mall: string;
  account: string;
  code: string;
};
export type StorefrontObservation = {
  checkedAt: string;
  link: StorefrontLink;
  state: "observed" | "unavailable";
  holdMarket?: boolean;
  reason?: string;
  base?: number;
  onSale?: boolean;
  pack?: number;
  stock?: number;
  minimumQuantity?: number;
  notPurchasable?: true;
  soldOut?: true;
  // Buyer-facing signals alone never satisfy price checks or prove an option was changed.
  listing?: "selling" | "sold" | "ended" | "missing" | "members" | "disputed";
  supplier?: string;
  supplierStatus?: "selling" | "sold" | "ended";
  options?: { name: string; available: boolean; surcharge: number; soldOut?: true }[];
};
const money = (v: unknown) =>
  /^-?\d+$/.test(String(v ?? "")) && Number.isSafeInteger(Number(v))
    ? Number(v)
    : null;
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
export function domeObservation(
  link: StorefrontLink,
  body: unknown,
  checkedAt: string,
): StorefrontObservation {
  const failure = (reason: string): StorefrontObservation => ({
    link,
    checkedAt,
    state: "unavailable",
    reason,
  });
  if (/^\d+$/.test(link.code) && record(body).result === false &&
      record(body).error === "구매할 수 없는 상품 입니다." && !record(body).data)
    return { ...failure("도매꾹 구매 불가 상품"), notPurchasable: true };
  const data = record(record(body).data),
    basis = record(data.basis),
    qty = record(data.qty);
  if (String(basis.no) !== link.code || record(data.seller).id !== link.account)
    return failure("마켓 계정·상품번호 미확인");
  const base = money(record(data.price).dome),
    pack = money(qty.domeUnit),
    stock = money(qty.inventory);
  if (
    base === null ||
    base <= 0 ||
    !pack ||
    pack <= 0 ||
    stock === null ||
    !basis.status ||
    typeof record(data.channel).dome !== "boolean"
  )
    return failure("기본가·판매상태·판매단위 확인 필요");
  let select = data.selectOpt;
  if (typeof select === "string" && select)
    try {
      select = JSON.parse(select);
    } catch {
      return failure("마켓 옵션 해석 불가");
    }
  const options: NonNullable<StorefrontObservation["options"]> = [];
  if (select && (!record(select).data || Array.isArray(record(select).data)))
    return failure("마켓 옵션 형식 확인 필요");
  for (const value of Object.values(record(record(select).data))) {
    const o = record(value),
      amount = money(o.domPrice),
      quantity = money(o.qty);
    if (
      typeof o.name !== "string" ||
      amount === null ||
      quantity === null ||
      !["0", "1"].includes(String(o.hid)) ||
      !["0", "1"].includes(String(o.dom))
    )
      return failure("옵션 선택·가격 미확인");
    options.push({
      name: o.name,
      available: String(o.hid) === "0" && String(o.dom) === "1" && quantity > 0,
      surcharge: amount,
      ...(String(o.hid) === "0" && String(o.dom) === "1" && quantity === 0 ? {soldOut:true as const} : {}),
    });
  }
  return {
    link,
    checkedAt,
    state: "observed",
    base,
    pack,
    stock,
    ...(Number(qty.domeMoq) > 0 && money(qty.domeMoq) !== null ? { minimumQuantity: Number(qty.domeMoq) } : {}),
    options,
    ...(basis.status === "품절" || (basis.status === "판매중" && record(data.channel).dome === true && stock === 0)
      ? {soldOut: true as const} : {}),
    onSale:
      basis.status === "판매중" &&
      record(data.channel).dome === true &&
      stock > 0,
  };
}
export async function readReceiptStorefront(
  link: StorefrontLink,
): Promise<StorefrontObservation> {
  const unknown = (reason: string): StorefrontObservation => ({
    link,
    checkedAt: new Date().toISOString(),
    state: "unavailable",
    reason,
  });
  if (!receiptMarketInUse(link.mall)) return unknown(unusedReceiptMarketReason);
  const address = marketProductUrl(link);
  if (!address) return unknown("판매자 자료 필요");
  if (link.mall !== "SMALL_00069") return readPublicOffer(link, address);
  try {
    const res = await fetch(
      address,
      {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(9000),
      },
    );
    if (!res.ok) {
      await res.body?.cancel();
      return {...unknown("마켓 조회 응답 "+res.status),holdMarket:[401,403,429].includes(res.status)};
    }
    return domeObservation(link, await res.json(), new Date().toISOString());
  } catch {
    return unknown("마켓 독립 조회 응답 미확인");
  }
}
export function matchStorefront(
  observed: StorefrontObservation,
  target: {
    base: number;
    pack: number;
    multi: boolean;
    options: { names: string[]; amount: number; available?: boolean }[];
  },
) {
  if (observed.state !== "observed") return observed.reason ?? "마켓 조회 대기";
  if (observed.pack !== undefined && observed.pack !== target.pack) return "마켓 판매단위 불일치";
  if (observed.onSale === false) return "마켓 판매중 상태 불일치";
  if (observed.base !== target.base) return observed.link.mall === "SMALL_00069" ? "마켓 기본가 불일치" : "마켓 표시가와 정책가 차이 · 할인 여부 확인";
  if (observed.onSale === undefined) return "마켓 판매상태 미확인";
  if (observed.pack === undefined) return "마켓 표시가 일치 · 판매단위 미확인";
  if (!target.multi && !observed.options?.length) return null;
  if (!target.options.length || !observed.options?.length)
    return "입고 옵션 구매가능 여부 미확인";
  const norm = (s: string) =>
    s.normalize("NFKC").replace(/[\s/]/g, "").toLowerCase();
  const matched = new Set<string>();
  for (const wanted of target.options) {
    const rows = observed.options.filter((o) =>
      wanted.names.some((name) => name && norm(o.name) === norm(name)),
    );
    if (rows.length !== 1 || matched.has(rows[0].name))
      return "입고 옵션 식별 미확인";
    matched.add(rows[0].name);
    if (rows[0].available !== (wanted.available ?? true) || rows[0].surcharge !== wanted.amount)
      return "마켓 옵션 판매상태·추가금 불일치";
  }
  return null;
}
