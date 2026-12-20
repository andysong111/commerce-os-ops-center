import { marketProductUrl } from "./receiptUniverseMarketOffer.ts";
import { receiptMarketInUse, unusedReceiptMarketReason } from "./receiptMarketUsage.ts";
import type {
  StorefrontLink,
  StorefrontObservation,
} from "./receiptMarketObservation";

export function storefrontWork(
  links: StorefrontLink[],
  observations: Map<string, StorefrontObservation>,
  productUrl = marketProductUrl,
) {
  const blocked = new Map<string, string>();
  const attempts = new Map<string, number>();
  const lastRead = new Map<string, number>();
  const seen = new Set<string>();
  for (const link of links) {
    if (seen.has(link.id)) throw Error("중복된 마켓 연동번호 확인 필요");
    seen.add(link.id);
    const o = observations.get(link.id);
    if (!o) continue;
    if (
      o.link.mall !== link.mall ||
      o.link.account !== link.account ||
      o.link.key !== link.key ||
      o.link.code !== link.code
    )
      throw Error("저장된 관측의 마켓 계정·상품번호가 달라졌습니다.");
    attempts.set(link.mall, (attempts.get(link.mall) ?? 0) + 1);
    const completedAt = Date.parse(o.checkedAt);
    if (Number.isFinite(completedAt))
      lastRead.set(
        link.mall,
        Math.max(lastRead.get(link.mall) ?? 0, completedAt),
      );
    if (o.holdMarket) blocked.set(link.mall, o.reason ?? "접근 제한");
  }
  const deferred = (l: StorefrontLink) =>
    !receiptMarketInUse(l.mall) ? unusedReceiptMarketReason : !productUrl(l)
      ? "해당 마켓 계정의 판매자 자료 필요"
      : blocked.has(l.mall)
        ? "이번 조회 보류 · " + blocked.get(l.mall)
        : "";
  const perMarket = new Map<string, StorefrontLink[]>();
  let done = 0;
  for (const l of links) {
    if (observations.has(l.id) || deferred(l)) done++;
    else {
      const list = perMarket.get(l.mall);
      if (list) list.push(l);
      else perMarket.set(l.mall, [l]);
    }
  }
  const queues = [...perMarket]
    .sort(
      ([a], [b]) =>
        (attempts.get(a) ?? 0) - (attempts.get(b) ?? 0) || a.localeCompare(b),
    )
    .map(([mall, links]) => ({ links, lastReadAt: lastRead.get(mall) ?? 0 }));
  return { queues, done, deferred };
}
export type MarketAuditRow = StorefrontLink & {
  base?: number;
  onSale?: boolean;
  options?: StorefrontObservation["options"];
  checkedAt?: string;
  reason: string;
};
export function summarizeMarkets(rows: MarketAuditRow[]) {
  const groups = new Map<
    string,
    {
      mall: string;
      account: string;
      total: number;
      sale: number;
      price: number;
      options: number;
      unknown: number;
    }
  >();
  for (const r of rows) {
    const id = JSON.stringify([r.mall, r.account]);
    const group = groups.get(id) ?? {
      mall: r.mall,
      account: r.account,
      total: 0,
      sale: 0,
      price: 0,
      options: 0,
      unknown: 0,
    };
    group.total++;
    if (r.onSale !== undefined) group.sale++;
    if (r.base !== undefined) group.price++;
    if (r.options?.length) group.options++;
    if (r.base === undefined && r.onSale === undefined && !r.options?.length)
      group.unknown++;
    groups.set(id, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      a.mall.localeCompare(b.mall) || a.account.localeCompare(b.account),
  );
}
