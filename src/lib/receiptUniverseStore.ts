import { monthlyDb, loadMonthlyPriceStatus } from "./monthlyPriceStore";
import { loadMonthlyPriceSources } from "./monthlyPriceSource";
import { readReceiptJournal } from "./receiptOnSaleStore";
import { receiptOnSaleTargets } from "./receiptOnSaleCore";
import { manualHash, receiptScope } from "./receiptManualFlow";
import { readSubmittedReceiptRows } from "./receiptManualStore";
import { monthlyMonth, purchaseRunDraftId } from "./monthlyPriceCore";
import { storeInventoryOperation } from "./inventoryStockControl";
import {
  ShoplingReadClient,
  shoplingReadConfigFromEnv,
  splitShoplingDateRange,
} from "./shopling/shoplingReadClient";
import { shoplingAccountFingerprint } from "./shopling/shoplingBcodeIndex";
import {
  readReceiptMarkets,
  receiptLinkMarkets,
  type ReceiptMarket,
} from "./receiptUniverseMarkets";
import {
  receiptCatalogHits,
  receiptCatalogIdentity,
  reconcileReceiptUniverse,
  type CatalogHit,
  type ReceiptIssue,
} from "./receiptUniverseCore";
import { loadProductPlanningSnapshot } from "./productDecisionLiveRefresh";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "./productGroupMarketRegistry";
import { normalizeInternalPriceGroup } from "./internalChinaPriceGroupPolicy";
import { readReceiptStorefront, matchStorefront, type StorefrontObservation } from "./receiptMarketObservation";
import { storefrontWork, summarizeMarkets, type MarketAuditRow } from "./receiptUniverseCoverage";
import { readMarketSlice } from "./receiptUniverseMarketReads";
import { receiptLinkScope } from "./receiptMarketUsage";

const operationType = "RECEIPT_REGISTERED_CATALOG_AUDIT";
type Segment = {
  start: string;
  end: string;
  goods: number;
  hits: CatalogHit[];
};
type DirectBatch = {
  keys: string[];
  hits: CatalogHit[];
  links: ReceiptMarket[];
  returned: string[];
  optionKeys: string[];
};
type LinkIssue = ReceiptMarket & { stage: string; reason: string };
type AuditReport = {
  codes: number;
  products: number;
  markets: number;
  links: number;
  issues: ReceiptIssue[];
  linkIssues: LinkIssue[];
  stateIssues: ReceiptIssue[];
  storefronts:MarketAuditRow[];
  marketAccounts:ReturnType<typeof summarizeMarkets>;
  checkedAt: string;
  scope: string;
};
type Clearance = {
  scope: string;
  sourceHash: string;
  blockers: number;
  incomplete: boolean;
  keys: string[];
  owners: Record<string, string[]>;
  retired: string[];
  unusedMarketKeys?: string[];
  linkHash: string;
  links: ReceiptMarket[];
  checkedAt: string;
};
const clearanceOperation = "RECEIPT_UNIVERSE_CLEARANCE";
export function accountScopeHash(
  rows: { key: string; id: string; mall: string }[],
) {
  return manualHash(
    rows
      .map((row) => [row.key, row.id, row.mall])
      .sort((a, b) => a[1].localeCompare(b[1])),
  );
}
export async function readReceiptClearance(id: string, scope: string) {
  const db = await monthlyDb();
  const result = await db
    .from("commerce_operation_runs")
    .select("input_snapshot")
    .eq("source_event_id", id)
    .eq("operation_type", clearanceOperation)
    .eq("status", "SUCCEEDED")
    .maybeSingle();
  const proof = (result.data as { input_snapshot?: Clearance } | null)
    ?.input_snapshot;
  if (
    result.error ||
    !proof ||
    proof.scope !== scope ||
    proof.incomplete ||
    !proof.keys.length
  )
    throw Error("실입고 전수 대조 결과에 확정 가능한 송신 대상이 없습니다.");
  return proof;
}

async function auditContext(
  rawId: unknown,
  rawMonth: unknown,
  attempt: string,
) {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(attempt))
    throw Error("대조 실행번호를 확인하세요.");
  const draftId = purchaseRunDraftId(rawId),
    month = monthlyMonth(rawMonth);
  const journal = await readReceiptJournal(draftId, true);
  const targets = receiptOnSaleTargets(draftId, journal).filter(
    (row) => row.quantity > 0,
  );
  if (
    !targets.length ||
    journal.some((row) => {
      const item = row.result_snapshot as { cycleMonth?: string };
      return item.cycleMonth && item.cycleMonth !== month;
    })
  )
    throw Error("선택한 차시의 실입고 전표를 확인하세요.");
  const config = shoplingReadConfigFromEnv(process.env);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
  }).format(new Date());
  const configured =
    process.env.SHOPLING_BCODE_CATALOG_START_DATE || "2000-01-01";
  const start = configured < "2000-01-01" ? configured : "2000-01-01";
  const scope = receiptScope(draftId, targets);
  const correlationId =
    "receipt-audit:" +
    manualHash([
      "catalog-v6",
      [...receiptLinkMarkets].sort(),
      shoplingAccountFingerprint(config),
      scope,
      month,
      start,
      attempt,
    ]);
  const db = await monthlyDb();
  const anchorId = correlationId + ":begin";
  const readAnchor = () =>
    db
      .from("commerce_operation_runs")
      .select("input_snapshot")
      .eq("source_event_id", anchorId)
      .eq("operation_type", "RECEIPT_UNIVERSE_OPENED")
      .maybeSingle();
  let anchor = await readAnchor();
  if (anchor.error) throw Error("전수 대조 시작 기록을 읽지 못했습니다.");
  if (!anchor.data) {
    await storeInventoryOperation({
      operationType: "RECEIPT_UNIVERSE_OPENED",
      correlationId,
      sourceEventId: anchorId,
      snapshot: { day: today },
    });
    anchor = await readAnchor();
  }
  const day = (anchor.data as { input_snapshot?: { day: string } } | null)
    ?.input_snapshot?.day;
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today)
    throw Error("조회 기준일을 확인하세요.");
  return {
    draftId,
    month,
    scope,
    correlationId,
    config,
    ranges: splitShoplingDateRange(start, day, 85),
    codes: targets.map((row) => row.barcode),
  };
}

export async function readReceiptUniverse(
  id: unknown,
  month: unknown,
  attempt: string,
  advance = false,
) {
  const ctx = await auditContext(id, month, attempt);
  const db = await monthlyDb();
  const saved = new Map<string, Segment>();
  const directs = new Map<string, DirectBatch>();
  const observations=new Map<string,StorefrontObservation>();
  let known: string[] | undefined;
  let models: Map<string, string[]> | undefined;
  let report: AuditReport | null = null;
  let clearanceId: string | null = null;
  for (let from = 0; ; from += 250) {
    const records = await db
      .from("commerce_operation_runs")
      .select("input_snapshot")
      .eq("operation_type", operationType)
      .eq("correlation_id", ctx.correlationId)
      .eq("status", "SUCCEEDED")
      .order("source_event_id")
      .range(from, from + 249);
    if (records.error || !Array.isArray(records.data))
      throw Error("조회 구간 기록을 읽을 수 없습니다.");
    for (const record of records.data) {
      const s = record.input_snapshot as Segment & {
        models?: [string, string[]][];
        storefront?:StorefrontObservation[];
        direct?: DirectBatch;
        known?: string[];
      };
      if(s.storefront)for(const o of s.storefront)observations.set(o.link.id,o);
      else if (s.models) models = new Map(s.models);
      else if (s.direct) directs.set(s.direct.keys.join(","), s.direct);
      else if (s.known) known = s.known;
      else saved.set(s.start, s);
    }
    if (records.data.length < 250) break;
  }
  const persist = (suffix: string, snapshot: unknown) =>
    storeInventoryOperation({
      operationType,
      correlationId: ctx.correlationId,
      sourceEventId: ctx.correlationId + ":" + suffix,
      snapshot,
    });
  const remaining = ctx.ranges.filter((r) => saved.get(r.start)?.end !== r.end);
  if (advance && !models) {
    models = await receiptModels(ctx.codes);
    await persist("models", { models: [...models] });
  }
  if (advance && remaining.length) {
    const client = new ShoplingReadClient(ctx.config);
    const started = Date.now();
    for (const range of remaining.slice(0, 6)) {
      const rows = await client.read("products", range, {
        productSearchType: "등록일",
        verifyProductList: true,
      });
      const segment: Segment = {
        ...range,
        goods: new Set(
          rows.map((row) => String((row as Record<string, unknown>).goods_key)),
        ).size,
        hits: receiptCatalogHits(ctx.codes, rows, models),
      };
      await persist(range.start, segment);
      saved.set(range.start, segment);
      if (Date.now() - started > 15000) break;
    }
  } else if (advance && !known) {
    const src = await loadMonthlyPriceSources(ctx.month, ctx.draftId);
    known = Array.from(
      new Set([
        ...Array.from(saved.values()).flatMap((s) =>
          s.hits.map((h) => h.goodsKey),
        ),
        ...src.candidates.map((c) => c.goodsKey).filter((k) => /^\d+$/.test(k)),
      ]),
    ).sort();
    await persist("known", { known });
  } else if (advance && known && !report) {
    const client = new ShoplingReadClient(ctx.config);
    let processed = 0;
    for (let i = 0; i < known.length; i += 5) {
      const keys = known.slice(i, i + 5);
      if (directs.has(keys.join(","))) continue;
      const [rows, links] = await Promise.all([
        client.readProductsByIds(keys, { verifyProductList: true }),
        readReceiptMarkets(ctx.config, keys),
      ]);
      const returned = Array.from(
        new Set(rows.map((r) => String(r.goods_key))),
      );
      if (returned.some((k) => !keys.includes(k)))
        throw Error("상품번호 직접 조회 결과 불일치");
      const direct = {
        keys,
        hits: receiptCatalogHits(ctx.codes, rows, models),
        links,
        returned,
        optionKeys: returned.filter(
          (k) => rows.filter((r) => String(r.goods_key) === k).length > 1,
        ),
      };
      await persist("direct:" + i, { direct });
      directs.set(keys.join(","), direct);
      if (++processed >= 2) break;
    }
    let marketPending=false;
    if(!processed){
      const links=[...directs.values()].flatMap(d=>d.links);
      const {queues}=storefrontWork(links,observations);
      marketPending=queues.length>0;
      if(marketPending)await readMarketSlice(queues,readReceiptStorefront,async results=>{
        await persist("storefront-pool:"+manualHash(results.map(o=>o.link.id).sort()),{storefront:results});
        for(const o of results)observations.set(o.link.id,o);
      });
    }
    if (!processed && !marketPending) {
      const [source, existing, receipts] = await Promise.all([
        loadMonthlyPriceSources(ctx.month, ctx.draftId),
        loadMonthlyPriceStatus(ctx.month, ctx.draftId),
        readSubmittedReceiptRows(ctx.draftId),
      ]);
      const hits = Array.from(saved.values()).flatMap((s) => s.hits);
      const direct = Array.from(directs.values());
      const directHits = direct.flatMap((d) => d.hits);
      const {active:links, unusedOnly} = receiptLinkScope(direct.flatMap((d) => d.links));
      const candidates = source.candidates.filter((c) =>
        /^\d+$/.test(c.goodsKey),
      );
      const planned = candidates.flatMap((c) =>
        c.options.map((o) => ({
          goodsKey: c.goodsKey,
          barcode: o.barcode,
          optionId: o.optionId,
        })),
      );
      const retiredSet = new Set(
        directHits.filter((h) => h.retirement).map((h) => h.goodsKey),
      );
      const activeHits = directHits.filter(
        (h) => h.parent !== "E" && !retiredSet.has(h.goodsKey) && !unusedOnly.has(h.goodsKey),
      );
      const issues = reconcileReceiptUniverse(ctx.codes, hits, planned).filter(
        (i) => !retiredSet.has(i.goodsKey) && !unusedOnly.has(i.goodsKey),
      );
      const stateIssues: ReceiptIssue[] = [];
      for (const hit of directHits.filter(
        (h) => h.proof === "option" && h.parent !== "E" && !unusedOnly.has(h.goodsKey),
      )) {
        if (hit.parent !== "B")
          stateIssues.push({ ...hit, reason: "샵플링 상품 판매중 전환 필요" });
        if (hit.option !== "B")
          stateIssues.push({ ...hit, reason: "입고 옵션 판매중 전환 필요" });
      }
      for (const batch of direct)
        for (const key of batch.keys)
          if (!batch.returned.includes(key))
            issues.push({
              barcode: "",
              goodsKey: key,
              optionId: "",
              reason: "상품번호 직접 조회 원장 없음 · 삭제·이관 이력 확인",
            });
      const oldRows = new Set(hits.map(receiptCatalogIdentity)),
        newRows = new Set(directHits.map(receiptCatalogIdentity));
      for (const h of hits)
        if (!newRows.has(receiptCatalogIdentity(h)))
          issues.push({ ...h, reason: "직접 조회와 등록일 조회 불일치" });
      for (const h of directHits)
        if (!oldRows.has(receiptCatalogIdentity(h)))
          issues.push({
            ...h,
            reason: "등록일 전체 조회에서 누락 또는 상태 변경",
          });
      const linked = new Set(links.map((l) => l.key));
      const activeByKey = new Map(activeHits.map((h) => [h.goodsKey, h]));
      for (const link of links) {
        const hit = activeByKey.get(link.key);
        if (!hit) continue;
        const group = normalizeInternalPriceGroup(hit.group);
        if (
          !group ||
          !PRODUCT_GROUP_MARKET_REGISTRY.some(
            (m) =>
              m.productGroup === group &&
              m.mallKey === link.mall &&
              m.accountIdLabel === link.account,
          )
        ) {
          issues.push({
            ...hit,
            reason:
              "마켓 계정의 가격 정책 그룹 확인 · " +
              link.account +
              " / " +
              link.code,
          });
        }
      }
      for (const h of directHits)
        if (h.parent !== "E" && !linked.has(h.goodsKey) && !unusedOnly.has(h.goodsKey))
          issues.push({ ...h, reason: "마켓 연동 없음" });
      for (const c of candidates)
        if (c.reason && !retiredSet.has(c.goodsKey) && !unusedOnly.has(c.goodsKey))
          for (const o of c.options)
            issues.push({
              goodsKey: c.goodsKey,
              barcode: o.barcode,
              optionId: o.optionId,
              reason: c.reason,
            });
      if (existing.run) {
        const inWorksheet = new Set(
          existing.items.map((item) => item.goods_key),
        );
        for (const row of hits)
          if (
            row.parent !== "E" &&
            !retiredSet.has(row.goodsKey) &&
              !unusedOnly.has(row.goodsKey) &&
            !inWorksheet.has(row.goodsKey)
          )
            issues.push({
              goodsKey: row.goodsKey,
              barcode: row.barcode,
              optionId: row.optionId,
              reason: "차시 가격 작업표에서 누락",
            });
      }
      const items = new Map(
        existing.items.map((item) => [item.goods_key, item]),
      );
      const linkIssues: LinkIssue[] = [];
      const multiple = new Set(direct.flatMap((d) => d.optionKeys));
      for (const link of links) {
        const item = items.get(link.key);
        for (const [stage, label] of [
          ["parent", "판매중"],
          ["options", "옵션"],
          ["price", "가격"],
        ]) {
          if (stage === "price" && item?.fixed_price_codes?.length) continue;
          if (stage === "options" && !multiple.has(link.key)) continue;
          const outcome = receipts.get(stage + "|" + link.id);
          if (outcome !== "success")
            linkIssues.push({
              ...link,
              stage: label,
              reason:
                outcome === "failure"
                  ? "마켓 거절"
                  : "OPS 자동 송신 영수증 미확인",
            });
        }
      }
      const costs=new Map(source.costs.map(c=>[c.barcode,c.unitCostKrw]));
      const coverage=storefrontWork(links,observations);
      const storefronts:MarketAuditRow[]=links.map(link=>{
        const o=observations.get(link.id);
        if(!o)return {...link,reason:coverage.deferred(link)||"독립 조회 대기"};
        const item=items.get(o.link.key);
        const target=item?.plan?.targets.find(t=>t.mallKey===o.link.mall);
        const targetOptions=item?.plan?.targets.find(t=>t.kind==="BASE_PRICE")?.options??[];
        const pack=new Set(item?.candidate.options.map(opt=>opt.unitsPerOrder));
        let reason=o.reason??"정책가·판매단위 확인 필요";
        if(o.state==="observed"){
          const scopeCosts=activeHits.filter(h=>h.goodsKey===o.link.key && h.proof==="option").map(h=>costs.get(h.barcode)??0);
          const offers=o.options?.length?o.options.filter(v=>v.available).map(v=>(o.base??0)+v.surcharge):[o.base??0];
          if(existing.run?.source_hash===source.sourceHash && target && pack.size===1)
            reason=matchStorefront(o,{base:target.target.sellPrice,pack:[...pack][0],multi:multiple.has(o.link.key),options:targetOptions.map(t=>({names:[t.optionName,t.optionValue],amount:t.targetAmount}))})??"정책가·판매상태 일치";
          if(o.onSale && !item?.fixed_price_codes?.length && o.pack===1 && scopeCosts.length && scopeCosts.every(v=>v>0) && offers.length && Math.max(...offers)<2*Math.min(...scopeCosts))
            reason="구매 가능 가격이 개당 입고원가 2배 미만";
        }
        return {...o.link,base:o.base,onSale:o.onSale,options:o.options,checkedAt:o.checkedAt,reason};
      });
      report = {
        scope: ctx.scope,
        codes: ctx.codes.length,
        products: new Set(hits.map((h) => h.goodsKey)).size,
        markets: new Set(links.map((l) => l.mall)).size,
        links: links.length,
        issues,
        stateIssues,
        storefronts,
        marketAccounts:summarizeMarkets(storefronts),
        linkIssues,
        checkedAt: new Date().toISOString(),
      };
      const blockedKeys = new Set(issues.map((i) => i.goodsKey));
      for (const link of links) if (!link.code) blockedKeys.add(link.key);
      const activeKeys = Array.from(
        new Set(
          activeHits
            .filter((h) => h.proof === "option" && !blockedKeys.has(h.goodsKey))
            .map((h) => h.goodsKey),
        ),
      ).sort();
      const owners = Object.fromEntries(
        ctx.codes.map((code) => [
          code,
          [
            ...new Set(
              activeHits
                .filter((h) => h.barcode === code && h.proof === "option")
                .map((h) => h.goodsKey),
            ),
          ].sort(),
        ]),
      );
      const blockers = issues.length + Number(!activeKeys.length);
      const baseline = links
        .filter((l) => activeKeys.includes(l.key))
        .sort((a, b) => a.id.localeCompare(b.id));
      const incomplete =
        hits.some((h) => !newRows.has(receiptCatalogIdentity(h))) ||
        directHits.some((h) => !oldRows.has(receiptCatalogIdentity(h)));
      const clearance = {
        marketCatalog: [...receiptLinkMarkets].sort(),
        unusedMarketKeys: [...unusedOnly].sort(),
        scope: ctx.scope,
        sourceHash: source.sourceHash,
        blockers,
        incomplete,
        keys: activeKeys,
        owners,
        retired: [...retiredSet].sort(),
        linkHash: accountScopeHash(baseline),
        links: baseline,
        checkedAt: report.checkedAt,
      };
      clearanceId =
        ctx.correlationId +
        ":" +
        manualHash([
          clearance.sourceHash,
          clearance.keys,
          owners,
          clearance.retired,
          baseline,
          blockers,
        ]);
      await storeInventoryOperation({
        operationType: clearanceOperation,
        correlationId: ctx.correlationId,
        sourceEventId: clearanceId,
        snapshot: clearance,
      });
      if (incomplete || !activeKeys.length) clearanceId = null;
    }
  }
  const complete = ctx.ranges.every(
    (range) => saved.get(range.start)?.end === range.end,
  );
  return {
    scope: ctx.scope,
    completed: saved.size,
    total: ctx.ranges.length,
    exactTotal: known?.length ?? 0,
    exactChecked: Array.from(directs.values()).reduce(
      (n, b) => n + b.keys.length,
      0,
    ),
    start: ctx.ranges[0].start,
    end: ctx.ranges.at(-1)!.end,
    report: complete ? report : null,
    marketChecked:storefrontWork([...directs.values()].flatMap(d=>d.links),observations).done,
    marketTotal:[...directs.values()].reduce((n,d)=>n+d.links.length,0),
    clearanceId,
    scannedGoods: Array.from(saved.values()).reduce((n, v) => n + v.goods, 0),
  };
}
async function receiptModels(codes: string[]) {
  const models = new Map<string, string[]>();
  for (const p of (await loadProductPlanningSnapshot()).products) {
    if (!p.modelNo || !codes.includes(p.barcode)) continue;
    const model = p.modelNo.trim().toUpperCase();
    models.set(model, [...new Set([...(models.get(model) ?? []), p.barcode])]);
  }
  return models;
}
