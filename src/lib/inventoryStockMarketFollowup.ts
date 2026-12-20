import { receiptMarketInUse } from "./receiptMarketUsage";
import { receiptMarketAccounts } from "./productGroupMarketRegistry";
import { retiringDomeAccount } from "./receiptSharedPolicy";
import { shoplingCatalogMarkets } from "./receiptUniverseMallCatalog";
import { domesinSearch, stockListingUrl } from "./inventoryStockMarketEvidence";
import type {
  StorefrontLink as Link,
  StorefrontObservation as Observation,
} from "./receiptMarketObservation";
import { optionValue, type StockProduct, type StockPlan } from "./inventoryStockMarketPlan";

import type { Cause } from "./inventoryStockMarketLabels";
export type Group = "auto" | "manual" | "verified" | "excluded";
export type A21Row = {
  id: string;
  key: string;
  time: number;
  option: boolean;
  flag: "O" | "X" | "△";
  optionFlag?: "O" | "X" | "△";
  sale: string;
  cause?: Cause;
};
export type MarketRow = {
  id: string;
  key: string;
  mall: string;
  accountGroup?: string;
  code: string;
  url: string;
  group: Group;
  cause: Cause;
  result: string;
  sale: string;
  offer: string;
  listing?: Observation["listing"];
  supplierStatus?: Observation["supplierStatus"];
  filters?: { selling: string; stopped: string };
  option?: boolean;
  sellerMatch?: string;
  note: string;
  checked?: string;
  sent?: number;
  next?: number;
};
export type MarketAudit = {
  products: StockProduct[];
  links: Link[];
  list: A21Row[];
  listTries: number;
  listAt?: number;
  listError?: string;
  listNext?: number;
  listCursor?: number;
  staging?: A21Row[];
  observations: Observation[];
  attempts: Record<string, number>;
  issue?: string;
  errors: number;
  retryAt?: number;
};
export const freshAudit = (): MarketAudit => ({
  products: [],
  links: [],
  list: [],
  listTries: 0,
  observations: [],
  attempts: {},
  errors: 0,
});
export const excluded = (l: Link) => !receiptMarketInUse(l.mall) || retiringDomeAccount(l);
export const delay = (tries: number) => (tries === 1 ? 120000 : 600000);
export function classifyMarketError(value: string): Cause {
  const reason = value.replace(/\s+/g, "");
  if (/로그인|패스워드|비밀번호|인증|access_?token|권한없/i.test(reason)) return "auth";
  if (/삭제상품|클렌징|삭제된|삭제되었|판매종료/.test(reason)) return "deleted";
  if (/상품코드가없|상품번호가없|상품번호미입력/.test(reason)) return "noCode";
  if (/1\.0상품|상품번호.*오류|구형상품/.test(reason)) return "invalid";
  if (/존재하지않|검색되지않|찾을수없|미존재/.test(reason)) return "missing";
  if (/금지|필수|제한|카테고리|정책/.test(reason)) return "policy";
  if (/시간초과|일시적|timeout|temporar|점검중/i.test(reason)) return "transient";
  return "failed";
}

// Accept a complete search page per query. Never attach another account's row by title/market code.
export function readMarketList(input: unknown, links: Link[], keys: string[], now: number) {
  if (!Array.isArray(input) || input.length > 500) throw Error("A21_ROWS");
  const seen = new Set<string>(),
    rows: A21Row[] = [];
  for (const v of input) {
    const l = links.find((l) => l.id === v?.id);
    if (
      !l ||
      !keys.includes(l.key) ||
      l.key !== v.key ||
      seen.has(v.id) ||
      (l.code && v.code !== l.code) ||
      (!l.code && v.code && v.code !== l.id) ||
      !["O", "X", "△"].includes(v.flag) ||
      typeof v.option !== "boolean" ||
      !Number.isSafeInteger(v.time) ||
      v.time < 0 ||
      v.time > now + 60000 ||
      !["품절", "판매중", "판매종료", "대기", ""].includes(v.sale)
    )
      throw Error("A21_IDENTITY");
    seen.add(l.id);
    rows.push({
      id: l.id,
      key: l.key,
      time: v.time,
      option: v.option,
      flag: v.flag,
      sale: v.sale,
      optionFlag: ["O", "X"].includes(v.optionFlag) ? v.optionFlag : "△",
      ...(v.flag === "X" ? { cause: classifyMarketError(String(v.failure ?? "").slice(0, 400)) } : {}),
    });
  }
  return rows;
}

export function transmission(
  p: StockProduct,
  row: A21Row | undefined,
  audit: MarketAudit,
): { result: string; cause?: Cause } {
  if (audit.listError)
    return { result: /로그인|확장/.test(audit.listError) ? "미조회" : "미확인", cause: "unavailable" };
  if (!row)
    return audit.listAt
      ? { result: "목록 없음", cause: "absent" }
      : { result: "미조회", cause: "unavailable" };
  const leg = p.legs.at(-1)!;
  // Shopling exposes only the latest operation and KST minute, not a per-leg transaction id.
  if (
    row.time < Math.floor(leg.sent / 60000) * 60000 ||
    row.time > leg.sent + 30 * 60000 ||
    row.option !== leg.option
  )
    return { result: "시각·유형 미확인", cause: "stale" };
  if (row.flag === "X") return { result: "실패", cause: row.cause ?? "failed" };
  if (row.flag !== "O") return { result: "처리 중", cause: "pending" };
  if (!row.option && row.sale !== (leg.target === "ON_SALE" ? "판매중" : "품절"))
    return { result: "성공 표시", cause: "stale" };
  if (p.legs.length > 1 && row.optionFlag !== "O")
    return row.optionFlag === "X"
      ? { result: "옵션 실패", cause: "partial" }
      : { result: "옵션 미확인", cause: "pending" };
  return { result: p.legs.length > 1 ? "최종 상태 성공" : "성공" };
}

export function observedStock(o: Observation | undefined, p: StockProduct) {
  if (!o || o.state !== "observed") return;
  if (p.optionId) {
    const matches = o.options?.filter((v) => p.names?.some((n) => optionValue(n) === optionValue(v.name)));
    if (matches?.length !== 1 || (matches[0].available ? o.onSale !== true : !matches[0].soldOut)) return;
    return matches[0].available;
  }
  if (o.options?.length) return;
  // Disabled channel, hidden/ended listing and generic 'cannot purchase' are not sold-out proof.
  if (o.link.mall === "SMALL_00069" && o.onSale === false && !o.soldOut) return;
  return o.onSale;
}

export function stockMarketRows(plan: StockPlan, a: MarketAudit): MarketRow[] {
  const list = new Map(a.list.map((r) => [r.id, r]));
  const obs = new Map(a.observations.map((o) => [o.link.id, o]));
  const held = new Set(a.observations.filter((o) => o.holdMarket).map((o) => o.link.mall));
  const rows: MarketRow[] = [];
  for (const p of a.products) {
    const links = a.links.filter((l) => l.key === p.key);
    if (!links.length)
      rows.push({
        key: p.key,
        id: "",
        mall: "마켓 미확인",
        code: "",
        url: "",
        group: "manual",
        cause: "empty",
        sale: "",
        result: "대상 없음",
        offer: "미확인",
        note: p.issue ?? "",
      });
    for (const l of links) {
      const r = list.get(l.id),
        o = obs.get(l.id),
        value = observedStock(o, p);
      const tx = transmission(p, r, a),
        address = stockListingUrl(l);
      const tries = a.attempts[l.id] ?? 0;
      const checkable = !!address && !excluded(l) && !p.issue && !held.has(l.mall);
      const match = value !== undefined && value === (plan.target === "ON_SALE");
      const listing = o?.listing;
      const signalConflict =
        listing === "disputed" ||
        (!p.optionId &&
          (plan.target === "SOLD_OUT" ? listing === "selling" : listing === "sold" || listing === "ended"));
      const observedAt = Date.parse(o?.checkedAt ?? "");
      const early = !!o && !!r && observedAt < r.time;
      const temporary =
        !!o &&
        !o.holdMarket &&
        (early ||
          signalConflict ||
          (value !== undefined && !match) ||
          /응답 미확인|응답 5\d\d|시간 초과/.test(o.reason ?? ""));
      const next =
        checkable && !o ? 0 : checkable && temporary && tries < 3 ? observedAt + delay(tries) : undefined;
      const manualFailure =
        tx.cause &&
        ["auth", "deleted", "missing", "invalid", "policy", "failed", "noCode", "partial"].includes(tx.cause);
      const cause: Cause = excluded(l)
        ? "inactive"
        : p.issue
          ? "changed"
          : !l.code
            ? "noCode"
            : signalConflict || (value !== undefined && !match)
              ? "mismatch"
              : manualFailure
                ? tx.cause!
                : !o && checkable
                  ? "waiting"
                  : (!o && held.has(l.mall)) || o?.holdMarket
                    ? "blocked"
                    : listing === "members"
                      ? "members"
                      : listing === "missing"
                        ? "notListed"
                        : listing && value === undefined
                          ? "publicOnly"
                          : (tx.cause ?? (match && !early ? "matched" : "unknown"));

      const autoList = !!a.listNext && !!tx.cause && !manualFailure;
      const group: Group =
        cause === "inactive"
          ? "excluded"
          : cause === "matched"
            ? "verified"
            : !manualFailure && l.code && !p.issue && (next !== undefined || autoList)
              ? "auto"
              : "manual";
      const accountGroups = receiptMarketAccounts(l.mall, l.account).map((m) => m.productGroup);
      rows.push({
        id: l.id,
        key: l.key,
        code: l.code,
        mall: shoplingCatalogMarkets[l.mall] || l.mall,
        accountGroup: retiringDomeAccount(l)
          ? "도매5"
          : accountGroups.length === 1
            ? accountGroups[0]
            : undefined,
        url: l.mall === "SMALL_00069" && address ? "https://domeggook.com/" + l.code : address,
        group,
        cause,
        result: tx.result,
        sale: r?.sale ?? "",
        listing,
        option: !!p.optionId,
        supplierStatus: o?.supplierStatus,
        filters:
          l.mall === "SMALL_00190" && /^[1-9]\d{4,11}$/.test(l.code) && o?.supplier && listing
            ? { selling: domesinSearch("TS1" + l.code, 0), stopped: domesinSearch("TS1" + l.code, 1) }
            : undefined,
        offer:
          value === undefined
            ? listing
              ? {
                  selling: "판매중 노출",
                  sold: "품절 표시",
                  ended: "판매 중단 표시",
                  members: "회원 확인 필요",
                  missing: "검색 결과 없음",
                  disputed: "결과 상충",
                }[listing] + (p.optionId ? " · 옵션 미확인" : "")
              : o?.notPurchasable
                ? "구매 불가 · 원인 미확인"
                : "미확인"
            : value
              ? "판매중"
              : "품절",
        note: p.issue ?? (early ? "전송보다 앞선 관측" : (o?.reason ?? "")),
        checked: o?.checkedAt,
        sent: r?.time,
        next,
      });
    }
  }
  return rows;
}
