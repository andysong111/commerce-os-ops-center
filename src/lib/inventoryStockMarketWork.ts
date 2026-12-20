import { storefrontWork } from "./receiptUniverseCoverage";
import { stockListingUrl } from "./inventoryStockMarketEvidence";
import { readMarketSlice } from "./receiptUniverseMarketReads";
import type {
  StorefrontLink as Link,
  StorefrontObservation as Observation,
} from "./receiptMarketObservation";
import type { ShoplingOptionVariant } from "./shopling/shoplingOptionStatus";
import { matchStockProduct, type StockPlan } from "./inventoryStockMarketPlan";
import {
  delay,
  excluded,
  readMarketList,
  stockMarketRows,
  transmission,
  type MarketAudit,
} from "./inventoryStockMarketFollowup";

export type MarketStep = {
  kind: "links" | "list" | "public" | "wait" | "done" | "held";
  keys?: string[];
  at?: number;
};
const listKeys = (a: MarketAudit) =>
  a.products.filter((p) => a.links.some((l) => l.key === p.key)).map((p) => p.key);

// The caller persists this cursor after each bounded slice. Never send a listing or change its links.
export function nextMarketStep(plan: StockPlan, a: MarketAudit, now: number): MarketStep {
  if (a.issue && a.errors >= 3) return { kind: "held" };
  if (a.retryAt && a.retryAt > now) return { kind: "wait", at: a.retryAt };
  if (a.products.length < plan.products.length)
    return {
      kind: "links",
      keys: plan.products.slice(a.products.length, a.products.length + 3).map((p) => p.key),
    };
  if (a.links.length && (!a.listTries || (a.listNext && a.listNext <= now) || a.listCursor)) {
    const start = a.listCursor ?? 0;
    return { kind: "list", keys: listKeys(a).slice(start, start + 12) };
  }
  const due = stockMarketRows(plan, a).flatMap((r) => (r.next === undefined ? [] : [r.next]));
  if (due.some((t) => t <= now)) return { kind: "public" };
  if (a.listNext) due.push(a.listNext);
  return due.length ? { kind: "wait", at: Math.min(...due) } : { kind: "done" };
}

export type StockReaders = {
  links: (keys: string[]) => Promise<Link[]>;
  variants: (keys: string[]) => Promise<ShoplingOptionVariant[]>;
  read: (l: Link) => Promise<Observation>;
};

export async function advanceMarketAudit(
  plan: StockPlan,
  previous: MarketAudit,
  now: number,
  readers: StockReaders,
  result?: { rows?: unknown; error?: string },
  holds: Record<string, number> = {},
) {
  const a = structuredClone(previous),
    step = nextMarketStep(plan, a, now);
  const keys = step.keys ?? [];
  if (step.kind === "links") {
    const links = await readers.links(keys);
    const variants = await readers.variants(keys);
    if (
      links.some((l) => !keys.includes(l.key) || !/^\d+$/.test(l.id) || !l.account || !l.mall) ||
      new Set([...a.links, ...links].map((l) => l.id)).size !== a.links.length + links.length
    )
      throw Error("LINK_SCOPE");
    for (const key of keys)
      a.products.push(matchStockProduct(plan.products.find((p) => p.key === key)!, plan, variants));
    a.links.push(...links.map((l) => ({ ...l, code: l.code ?? "" })));
  } else if (step.kind === "list") {
    const cursor = a.listCursor ?? 0;
    a.listNext = undefined;
    if (result?.error === "busy") return { ...a, listNext: now + 30000, retryAt: now + 30000 };
    try {
      const rows = readMarketList(result?.rows, a.links, keys, now);
      const all = [...(a.staging ?? []), ...rows];
      if (cursor + keys.length < listKeys(a).length) {
        a.staging = all;
        a.listCursor = cursor + keys.length;
        return a;
      }
      a.list = all;
      a.listAt = now;
      a.listError = undefined;
    } catch {
      a.listError =
        result?.error === "extension"
          ? "확장 v0.6.69 이상 연결 필요"
          : result?.error === "login"
            ? "샵플링 로그인 필요"
            : "A21 검색 범위·연동번호·상품번호 또는 결과 형식 확인 필요";
    }
    a.listCursor = undefined;
    a.staging = undefined;
    a.listTries++;
    if (
      !a.listError &&
      a.listTries < 3 &&
      a.links.some((l) => {
        const p = a.products.find((p) => p.key === l.key)!;
        const tx = transmission(
          p,
          a.list.find((r) => r.id === l.id),
          a,
        );
        return (
          !excluded(l) &&
          !p.issue &&
          l.code &&
          ["transient", "absent", "pending", "stale"].includes(tx.cause ?? "")
        );
      })
    )
      a.listNext = now + delay(a.listTries);
  } else if (step.kind === "public") {
    const due = new Set(
      stockMarketRows(plan, a)
        .filter((r) => r.next !== undefined && r.next <= now)
        .map((r) => r.id),
    );
    const obs = new Map(a.observations.map((o) => [o.link.id, o]));
    for (const l of a.links)
      if (due.has(l.id) && (holds[l.mall] ?? 0) > now) {
        obs.set(l.id, {
          link: l,
          checkedAt: new Date(now).toISOString(),
          state: "unavailable",
          holdMarket: true,
          reason: "같은 마켓의 접근 제한",
        });
        due.delete(l.id);
      }
    // Keep previous evidence for reads which don't fit this slice.
    const prior = new Map([...obs].filter(([id]) => !due.has(id)));
    const { queues } = storefrontWork(a.links, prior, stockListingUrl);
    const active = queues.map((q) => ({ ...q, links: q.links.filter((l) => due.has(l.id)) }));
    await readMarketSlice(
      active,
      readers.read,
      async (batch) => {
        for (const o of batch) {
          if (!Number.isFinite(Date.parse(o.checkedAt)) || Date.parse(o.checkedAt) < now - 1000)
            throw Error("STALE_READ");
          obs.set(o.link.id, o);
          a.attempts[o.link.id] = (a.attempts[o.link.id] ?? 0) + 1;
          if (o.holdMarket) holds[o.link.mall] = Date.now() + 3600000;
        }
      },
      { budgetMs: 12000, maxReads: 24, intervalMs: 750 },
    );
    a.observations = [...obs.values()];
  } else throw Error("NOT_DUE");
  a.issue = undefined;
  a.errors = 0;
  a.retryAt = undefined;
  return a;
}
