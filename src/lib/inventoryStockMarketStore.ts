import { createHash, randomUUID } from "node:crypto";
import { sellerLookup } from "./inventoryStockMarketLabels";
import { createSupabaseAdminClient } from "./supabase/admin";
import { SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE as sync } from "./inventoryStockControl";
import { readReceiptMarkets } from "./receiptUniverseMarkets";
import { readStockListing } from "./inventoryStockMarketEvidence";
import { shoplingReadConfigFromEnv } from "./shopling/shoplingReadClient";
import { readShoplingStockVariants } from "./shopling/shoplingOptionStatus";
import { stockMarketPlan, type StockPlan } from "./inventoryStockMarketPlan";
import {
  delay,
  freshAudit,
  stockMarketRows,
  type MarketAudit,
  type MarketRow,
} from "./inventoryStockMarketFollowup";
import {
  advanceMarketAudit,
  nextMarketStep,
  type MarketStep,
  type StockReaders,
} from "./inventoryStockMarketWork";

const table = "commerce_operation_runs",
  follow = "INVENTORY_STOCK_MARKET_CHECK",
  lease = follow + "_LEASE";
const day = 86400000;
type Db = NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;
type Head = {
  id: string;
  barcode: string;
  target: "ON_SALE" | "SOLD_OUT";
  started_at: string;
  code: string;
  outcome: string;
};
export type Handling = "open" | "working" | "reviewed";
type Mark = { state: Handling; at: string };
export type MarketView = Head & {
  revision: number;
  step: MarketStep;
  products: number;
  checked: number;
  submitted: number;
  warnings: number;
  delivery?: boolean;
  resume?: MarketStep;
  issue?: string;
  rows: (MarketRow & { mark?: Mark })[];
  updated?: number;
  prior?: number;
};
type Saved = { revision: number; audit: MarketAudit; view: MarketView; marks: Record<string, Mark> };
type Lease = { lock: string; expires: number; holds: Record<string, number> };
const readers: StockReaders = {
  links: (keys) => readReceiptMarkets(shoplingReadConfigFromEnv(process.env), keys),
  variants: readShoplingStockVariants,
  read: readStockListing,
};
const base = (op: string, source: string, correlation: string) => ({
  operation_type: op,
  source_event_id: source,
  correlation_id: correlation,
  source: "COMMERCE_OS_INVENTORY_STOCK_CONTROL",
  actor_type: "SYSTEM",
  status: "RUNNING",
});
function rows<T>(result: { data: unknown; error: unknown }): T[] {
  if (result.error || !Array.isArray(result.data)) throw Error("MARKET_STORE");
  return result.data as T[];
}
const idOf = (id: string) => "stock-market:v1:" + id;

async function heads(db: Db, barcode?: string) {
  const select =
    "id,started_at,barcode:input_snapshot->>barcode,target:input_snapshot->>desiredStatus,code:input_snapshot->evidence->>code,outcome:input_snapshot->>outcome";
  const q = db.from(table).select(select).eq("operation_type", sync).eq("status", "SUCCEEDED");
  if (barcode) q.eq("input_snapshot->>barcode", barcode).limit(2);
  else q.gt("started_at", new Date(Date.now() - 30 * day).toISOString()).limit(1000);
  const events = rows<Head>(await q.order("started_at", { ascending: false }));
  if (events.length === 1000) throw Error("MARKET_RANGE");
  const current = new Map<string, Head>();
  for (const h of events) {
    const prior = current.get(h.barcode);
    if (!prior) current.set(h.barcode, h);
    else if (prior.id !== h.id && prior.started_at === h.started_at) prior.outcome = "UNCERTAIN";
  }
  return [...current.values()].filter(
    (h) =>
      ["SUCCEEDED", "FAILED", "UNCERTAIN"].includes(h.outcome) &&
      ["SOLD_OUT", "ON_SALE"].includes(h.target) &&
      /^B[A-Z]{1,2}\d+-\d+$/.test(h.barcode) &&
      h.code !== "HF99_ENDED_ONLY_NO_TRANSMISSION",
  );
}
function accepted(h: Head) {
  return h.outcome === "SUCCEEDED" && h.code === "SHOPLING_HF102_MARKET_PLAN_ACCEPTED";
}
function deliveryCheck(h: Head): MarketRow {
  const cause =
    h.code === "SHOPLING_HF102_PARTIAL_OR_UNCERTAIN"
      ? "partial"
      : /LOGIN|START_FAILED|A21_TAB_MISSING/.test(h.code)
        ? "before"
        : h.outcome === "SUCCEEDED" && !accepted(h)
          ? "legacy"
          : "receipt";
  return {
    id: "",
    key: "접수",
    mall: "지시 확인",
    code: "",
    url: "",
    group: "manual",
    cause,
    result: cause === "legacy" ? "이전 접수" : "접수 미확인",
    sale: "",
    offer: "미확인",
    note: /^[A-Z0-9_]{1,85}$/.test(h.code) ? h.code : "원본 접수 점검 필요",
  };
}

export async function marketBoard(db: Db, barcode?: string) {
  const latest = await heads(db, barcode),
    views = new Map<string, MarketView>();
  for (let i = 0; i < latest.length; i += 40) {
    const query = db
      .from(table)
      .select("view:result_snapshot->view")
      .eq("operation_type", follow)
      .in(
        "source_event_id",
        latest.slice(i, i + 40).map((h) => idOf(h.id)),
      );
    for (const { view } of rows<{ view: MarketView }>(await query)) views.set(view.id, view);
  }
  return latest.map((h) => {
    const view = views.get(h.id);
    if (view && view.barcode === h.barcode && view.target === h.target) {
      if (view.step.kind === "wait" && view.resume && Number(view.step.at) <= Date.now())
        return { ...view, step: view.resume };
      return view;
    }
    if (!accepted(h)) return present(h, null, freshAudit(), {}, 0, Date.now());
    const age = Date.now() - Date.parse(h.started_at);
    const step: MarketStep =
      age > day
        ? { kind: "held" }
        : age < 60000
          ? { kind: "wait", at: Date.parse(h.started_at) + 60000 }
          : { kind: "links" };
    return {
      ...h,
      revision: 0,
      products: 0,
      checked: 0,
      submitted: 0,
      warnings: 0,
      rows: [],
      step,
      ...(age > day ? { issue: "이전 접수 · 현재 상태 조회 가능" } : {}),
    } satisfies MarketView;
  });
}

// Cross-tab, cross-instance single reader. A crashed invocation expires without unlocking a newer reader.
async function acquire(db: Db) {
  const source = "stock-market:reader";
  const initial: Lease = { lock: randomUUID(), expires: 0, holds: {} };
  const cur = async () =>
    rows<{ result_snapshot: Lease }>(
      await db
        .from(table)
        .select("result_snapshot")
        .eq("operation_type", lease)
        .eq("source_event_id", source),
    )[0]?.result_snapshot;
  let previous = await cur();
  if (!previous) {
    const init = await db
      .from(table)
      .upsert(
        { ...base(lease, source, source), result_snapshot: initial },
        { onConflict: "source_event_id", ignoreDuplicates: true },
      )
      .select("id");
    if (init.error) throw Error("MARKET_STORE");
    previous = await cur();
  }
  if (!previous || previous.expires > Date.now()) throw Error("MARKET_BUSY");
  const update = async (old: string, snapshot: Lease) =>
    rows(
      await db
        .from(table)
        .update({ updated_at: new Date().toISOString(), result_snapshot: snapshot })
        .eq("operation_type", lease)
        .eq("source_event_id", source)
        .eq("result_snapshot->>lock", old)
        .select("id"),
    ).length === 1;
  const token = { lock: randomUUID(), expires: Date.now() + 135000, holds: previous.holds };
  if (!(await update(previous.lock, token))) throw Error("MARKET_BUSY");
  return {
    holds: token.holds,
    release: () => update(token.lock, { ...token, lock: randomUUID(), expires: 0 }),
  };
}

export type MarketCommand = {
  id: string;
  barcode: string;
  revision: number;
  action: "advance" | "recheck" | "mark";
  link?: string;
  state?: Handling;
  list?: { rows?: unknown; error?: string };
};

function present(
  h: Head,
  plan: StockPlan | null,
  audit: MarketAudit,
  marks: Saved["marks"],
  revision: number,
  now: number,
  prior?: number,
): MarketView {
  const data = plan ? stockMarketRows(plan, audit) : [deliveryCheck(h)];
  const linked = new Map(audit.links.map((l) => [l.id, l]));
  for (const row of data) {
    const link = linked.get(row.id);
    if (!link || !link.code || row.group === "excluded" || row.cause === "changed") continue;
    const account = link.mall === "SMALL_00130" && link.account === "andy801" ? "LO10021509" : link.account;
    row.sellerMatch = createHash("sha256")
      .update(sellerLookup(row.mall, account, link.code))
      .digest("hex");
  }
  const complete = audit.products.length === plan?.products.length;
  const current = plan ? nextMarketStep(plan, audit, now) : { kind: "held" as const };
  const resume =
    plan && current.kind === "wait" && current.at ? nextMarketStep(plan, audit, current.at) : undefined;
  return {
    ...h,
    delivery: !plan,
    revision,
    updated: now,
    step: current,
    resume,
    products: plan?.products.length ?? 0,
    checked: audit.products.length,
    submitted: plan?.submitted ?? 0,
    warnings: plan?.warnings ?? 0,
    issue: !plan
      ? "접수 영수증과 상품·옵션 계획 확인 필요"
      : audit.issue ||
        audit.listError ||
        (complete &&
        plan.submitted !==
          audit.links.reduce((n, l) => n + audit.products.find((p) => p.key === l.key)!.legs.length, 0)
          ? "접수 수와 현재 연동 수가 다릅니다. 전송 당시 대상 내역을 대조하세요."
          : undefined),
    rows: data.map((r) => ({ ...r, mark: marks[r.id || "key-" + r.key] })),
    prior,
  };
}

export async function updateMarketBoard(db: Db, c: MarketCommand, io: StockReaders = readers) {
  const lock = await acquire(db);
  try {
    const [h] = await heads(db, c.barcode);
    if (!h || h.id !== c.id) throw Error("MARKET_STALE");
    const source = idOf(h.id);
    const saved = rows<{ result_snapshot: Saved }>(
      await db
        .from(table)
        .select("result_snapshot")
        .eq("operation_type", follow)
        .eq("source_event_id", source),
    )[0]?.result_snapshot;
    if (c.revision !== (saved?.revision ?? 0)) throw Error("MARKET_STALE");
    const original = rows<{ input_snapshot: unknown }>(
      await db.from(table).select("input_snapshot").eq("operation_type", sync).eq("id", h.id),
    )[0];
    const plan = stockMarketPlan(original?.input_snapshot);
    if (plan && (plan.barcode !== h.barcode || plan.target !== h.target)) throw Error("MARKET_STALE");
    const now = Date.now(),
      elapsed = now - Date.parse(h.started_at);
    let a = saved?.audit ?? freshAudit(),
      marks = saved?.marks ?? {},
      prior = saved?.view.prior;
    if (!accepted(h) && c.action !== "mark") throw Error("MARKET_STALE");
    if (c.action === "mark") {
      const item = (saved?.view.rows ?? (plan ? [] : [deliveryCheck(h)])).find(
        (r) => (r.id || "key-" + r.key) === c.link,
      );
      if (
        !item ||
        item.group !== "manual" ||
        !c.link ||
        !c.state ||
        !["working", "reviewed", "open"].includes(c.state)
      )
        throw Error("MARKET_STALE");
      marks = { ...marks, [c.link]: { state: c.state, at: new Date(now).toISOString() } };
    } else if (plan && c.action === "recheck") {
      if (
        elapsed < 60000 ||
        (saved &&
          (now - Number(saved.view.updated) < 15000 ||
            !["done", "held", "wait"].includes(saved.view.step.kind)))
      )
        throw Error("MARKET_BUSY");
      prior = saved?.view.rows.length;
      // Keep a review snapshot. A review of an old link never transfers to a new listing.
      if (saved) {
        const archive = await db
          .from(table)
          .upsert(
            {
              ...base(follow + "_HISTORY", source + ":" + saved.revision, source),
              status: "SUCCEEDED",
              finished_at: new Date(now).toISOString(),
              result_snapshot: saved,
            },
            { onConflict: "source_event_id", ignoreDuplicates: true },
          )
          .select("id");
        if (archive.error) throw Error("MARKET_STORE");
      }
      a = freshAudit();
      marks = {};
    } else if (plan && c.action === "advance") {
      const step = nextMarketStep(plan, a, now);
      if (
        (!saved && (elapsed < 60000 || elapsed > day)) ||
        ["done", "wait", "held"].includes(step.kind) ||
        (step.kind === "list") !== !!c.list
      )
        throw Error("MARKET_STALE");
      try {
        a = await advanceMarketAudit(plan, a, now, io, c.list, lock.holds);
      } catch {
        a.errors++;
        a.issue = step.kind === "links" ? "샵플링 상품·연동 조회 확인 필요" : "판매글 조회 응답 확인 필요";
        a.retryAt = now + delay(a.errors);
      }
    }
    if ((await heads(db, c.barcode))[0]?.id !== h.id) throw Error("MARKET_STALE");
    const revision = c.revision + 1,
      view = present(h, plan, a, marks, revision, Date.now(), prior);
    const result_snapshot: Saved = { revision, audit: a, view, marks };
    const review = view.issue || view.rows.some((r) => r.group === "manual");
    const status =
      view.step.kind === "held"
        ? "AWAITING_APPROVAL"
        : view.step.kind === "done"
          ? review
            ? "AWAITING_APPROVAL"
            : "SUCCEEDED"
          : "RUNNING";
    const payload = {
      result_snapshot,
      status,
      updated_at: new Date().toISOString(),
      finished_at: status === "SUCCEEDED" ? new Date().toISOString() : null,
    };
    const write = saved
      ? db
          .from(table)
          .update(payload)
          .eq("operation_type", follow)
          .eq("source_event_id", source)
          .eq("result_snapshot->>revision", c.revision)
      : db.from(table).upsert(
          {
            ...base(follow, source, "stock-market:" + h.barcode),
            ...payload,
            input_snapshot: { source: h.id },
          },
          { onConflict: "source_event_id", ignoreDuplicates: true },
        );
    if (rows(await write.select("id")).length !== 1) throw Error("MARKET_STALE");
    return view;
  } finally {
    await lock.release();
  }
}

export async function stockMarketDb() {
  const db = await createSupabaseAdminClient();
  if (!db) throw Error("MARKET_STORE");
  return db;
}
