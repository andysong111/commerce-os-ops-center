import { approvedDispatchUnits, type DispatchProof } from "./receiptApprovedDispatch";
import { readSeoPages } from "./seoStoragePages";
import { readSellerEvidence, readCycleAcceptances } from "./receiptSellerEvidenceStore";
import { appliesToNextReceipt, inSellerAuditWindow, sameSellerLink, sellerOfferChoice, sellerOfferSignature } from "./receiptSellerOffers";
import { monthlyDb, loadMonthlyPriceStatus } from "./monthlyPriceStore";
import { loadMonthlyPriceSources } from "./monthlyPriceSource";
import { readReceiptJournal } from "./receiptOnSaleStore";
import { receiptOnSaleTargets } from "./receiptOnSaleCore";
import { manualPricePlan, receiptScope } from "./receiptManualFlow";
import { receiptLinkMarkets } from "./receiptUniverseMarkets";
import { receiptMarketInUse } from "./receiptMarketUsage";
import { monthlyMonth, purchaseRunDraftId } from "./monthlyPriceCore";
import { loadProductPlanningSnapshot } from "./productDecisionLiveRefresh";
import { readFixedSellingCosts } from "./fixedSellingCostStore";
import { inactiveReceiptListing, receiptCatalogIdentity, type CatalogHit } from "./receiptUniverseCore";
import { storefrontWork } from "./receiptUniverseCoverage";
import type {
  StorefrontLink,
  StorefrontObservation,
} from "./receiptMarketObservation";
import {
  correctionRow,
  correctionFilters,
  correctionMatches,
  type CorrectionFilter,
  type SkuBasis,
} from "./receiptUniverseCorrections";

type AuditPart = {
  hits?: CatalogHit[];
  direct?: {
    keys?: string[];
    hits: CatalogHit[];
    links: StorefrontLink[];
    optionKeys: string[];
  };
  storefront?: StorefrontObservation[];
};
const append = (map: Map<string, CatalogHit[]>, h: CatalogHit) => {
  const list = map.get(h.goodsKey);
  if (list) list.push(h);
  else map.set(h.goodsKey, [h]);
};
export async function readReceiptCorrectionScope(
  id: unknown,
  cycle: unknown,
) {
  const draftId = purchaseRunDraftId(id),
    month = monthlyMonth(cycle);
  const journal = await readReceiptJournal(draftId, true);
  const targets = receiptOnSaleTargets(draftId, journal).filter(
    (t) => t.quantity > 0,
  );
  if (
    !targets.length ||
    journal.some((e) => {
      const m = (e.result_snapshot as { cycleMonth?: string })?.cycleMonth;
      return m && m !== month;
    })
  )
    throw Error("이 차시의 확정 입고전표를 확인하세요.");
  const db = await monthlyDb(),
    scope = receiptScope(draftId, targets);
  const last = await db
    .from("commerce_operation_runs")
    .select("correlation_id,finished_at,marketCatalog:input_snapshot->marketCatalog")
    .eq("operation_type", "RECEIPT_UNIVERSE_CLEARANCE")
    .eq("status", "SUCCEEDED")
    .eq("input_snapshot->>scope", scope)
    .order("finished_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (last.error) throw Error("완료된 대조 기록을 읽을 수 없습니다.");
  if (!last.data) throw Error("이 차시의 실입고 전체 대조를 먼저 완료하세요.");
  const audit = last.data as { correlation_id: string; finished_at: string; marketCatalog: unknown };
  if (
    !/^receipt-audit:[a-f0-9]{64}$/.test(audit.correlation_id) ||
    !Number.isFinite(Date.parse(audit.finished_at))
  )
    throw Error("완료된 대조의 실행번호·시각 확인 필요");
  const planningRead = loadProductPlanningSnapshot();
  const auditId=audit.correlation_id.slice("receipt-audit:".length);
  const [source, existing, planning, fixed, sellerData, acceptances] = await Promise.all([
    loadMonthlyPriceSources(month, draftId, planningRead),
    loadMonthlyPriceStatus(month, draftId),
    planningRead,
    readFixedSellingCosts(),
    readSellerEvidence(draftId,month,scope,auditId),
    readCycleAcceptances(month),
  ]);
  const {evidence:sellerOffers,history}=sellerData;
  const fixedCodes = new Set(fixed.map((f) => f.barcode));
  const skus = new Map<string, SkuBasis>();
  const byCode = new Map(
    planning.products
      .filter((p) => p.skuActive !== false)
      .map((p) => [p.barcode, p]),
  );
  for (const target of targets) {
    const sku = byCode.get(target.barcode);
    skus.set(target.barcode, {
      name: sku?.productName ?? "",
      optionName: sku?.optionName ?? "",
      cost:
        source.costs.find((c) => c.barcode === target.barcode)?.unitCostKrw ??
        0,
    });
  }
  const catalog = new Map<string, CatalogHit[]>(),
    queriedKeys = new Set<string>(),
    direct = new Map<string, CatalogHit[]>(),
    multi = new Set<string>();
  const observations = new Map<string, StorefrontObservation>(),
    links: StorefrontLink[] = [];
  for (let offset = 0; ; offset += 250) {
    const part = await db
      .from("commerce_operation_runs")
      .select("input_snapshot")
      .eq("operation_type", "RECEIPT_REGISTERED_CATALOG_AUDIT")
      .eq("correlation_id", audit.correlation_id)
      .eq("status", "SUCCEEDED")
      .order("source_event_id")
      .range(offset, offset + 249);
    if (part.error || !Array.isArray(part.data))
      throw Error("저장된 대조 자료를 읽을 수 없습니다.");
    for (const row of part.data) {
      const p = row.input_snapshot as AuditPart;
      for (const h of p.hits ?? []) append(catalog, h);
      if (p.direct) {
        for (const key of p.direct.keys ?? []) queriedKeys.add(key);
        links.push(...p.direct.links);
        for (const key of p.direct.optionKeys) multi.add(key);
        for (const h of p.direct.hits) append(direct, h);
      }
      for (const o of p.storefront ?? []) observations.set(o.link.id, o);
    }
    if (part.data.length < 250) break;
  }
  const coverage = storefrontWork(links, observations);
  if (coverage.done !== links.length)
    throw Error(
      "완료 당시 마켓 조회 증빙이 부족합니다. 실입고 전체 대조가 필요합니다.",
    );
  const candidates = new Map(source.candidates.map((c) => [c.goodsKey, c])),
    items = new Map(existing.items.map((i) => [i.goods_key, i]));
  const different = new Set<string>();
  for (const key of new Set([...catalog.keys(), ...direct.keys()])) {
    const identity = (hits: CatalogHit[]) =>
      [...new Set(hits.map(receiptCatalogIdentity))].sort();
    if (
      JSON.stringify(identity(catalog.get(key) ?? [])) !==
      JSON.stringify(identity(direct.get(key) ?? []))
    )
      different.add(key);
  }
  const approvals=await readSeoPages(()=>db.from("commerce_operation_runs").select("input_snapshot,finished_at")
    .eq("operation_type","RECEIPT_DISPATCH_OPTIONS").eq("status","SUCCEEDED"),"source_event_id");
  approvals.sort((a,b)=>String(b.finished_at).localeCompare(String(a.finished_at)));
  const byGoods=new Map<string,DispatchProof>();
  for (const record of approvals) {
    const proof=record.input_snapshot as DispatchProof;
    if(proof?.goods && Array.isArray(proof.options) && !byGoods.has(proof.goods)) byGoods.set(proof.goods,proof);
  }
  const samePriceSource = existing.run?.source_hash === source.sourceHash;
  const observedTimes = new Map([...observations].map(([id,o])=>[id,o.checkedAt]));
  const receivedTimes=new Map(targets.map(t=>[t.barcode,t.receivedAt]));
  const rows = links.map((link) => {
    const item = items.get(link.key);
    const raw = observations.get(link.id);
    const imported = sellerOffers.get(link.id);
    const saved = imported && inSellerAuditWindow(imported,raw?.checkedAt ?? audit.finished_at) ? imported : undefined;
    const evidence = saved && sameSellerLink(link,saved.link) ? sellerOfferChoice(raw,saved) : raw;
    const hits=direct.get(link.key) ?? [];
    const approval = acceptances.findLast(a=>appliesToNextReceipt(a,a.agreedAt,draftId,month,receivedTimes.get(a.barcode)??0) && sameSellerLink(a.link,link) && hits.length===1 &&
      hits[0].proof==="option" && hits[0].barcode===a.barcode && hits[0].optionId===a.optionId &&
      String(hits[0].group).trim().replace(/번$/,"")===a.catalogGroup);
    const row=correctionRow({
      link,
      hits,
      multi: multi.has(link.key),
      inconsistent: different.has(link.key),
      observed: evidence,
      warehouseUnits: approvedDispatchUnits(hits,byGoods.get(link.key)),
      useSellerNames: !!saved && evidence?.state==="observed",
      accountPolicy: approval?.nextGroup,
      deferred: evidence?.reason || coverage.deferred(link),
      skus,
      candidate: candidates.get(link.key),
      plan: samePriceSource ? (item?.plan ?? undefined) : undefined,
      fixed: fixedCodes,
    });
    const refs=history.get(link.id)?.filter(ref=>sameSellerLink(link,ref.link) &&
      row.details.some(d=>d.optionId===ref.optionId && d.barcode===ref.barcode));
    if(refs?.length) row.sellerHistory=refs.map(({optionId,barcode,observedAt,price})=>({optionId,barcode,observedAt,price}));
    if(approval && row.catalogGroup && links.some(peer=>peer.key===link.key && peer.mall===link.mall && peer.account!==link.account)) {
      row.sharedAccountPrice=true;
      row.reason="다른 계정과 쇼핑몰별 저장가 공유 · 계정별 전용 연결 확인 필요";
    }
    if(saved && evidence && sameSellerLink(link,saved.link) && evidence.checkedAt===saved.checkedAt) {
      observedTimes.set(link.id,evidence.checkedAt);
      row.sellerSource="seller-offer:"+evidence.checkedAt+":"+sellerOfferSignature(evidence);
    }
    return row;
  });
  const provenCodes = new Set(
    links.filter(l=>receiptMarketInUse(l.mall)).flatMap((l) =>
      (direct.get(l.key) ?? [])
        .filter(
          (h) => h.proof === "option" && !inactiveReceiptListing(h),
        )
        .map((h) => h.barcode),
    ),
  );
  const unlinkedCodes = targets.filter((t) => !provenCodes.has(t.barcode)).map((t) => t.barcode);
  const allMarkets = Array.isArray(audit.marketCatalog) &&
    receiptLinkMarkets.every(mall => (audit.marketCatalog as unknown[]).includes(mall));
  const auditedKeys = [...new Set([...queriedKeys, ...direct.keys(), ...catalog.keys()])].sort();
  return { rows, observations, sellerOffers, acceptances, observedTimes, receiptScope:scope, checkedAt: audit.finished_at, unlinkedCodes, auditId: audit.correlation_id.slice("receipt-audit:".length),
    allMarkets, waiting: manualPricePlan(existing.items).waiting, auditedKeys };
}

export async function readReceiptCorrections(
  id: unknown, cycle: unknown, filter: CorrectionFilter, search: string, page: number,
) {
  const { rows, checkedAt, unlinkedCodes } = await readReceiptCorrectionScope(id, cycle);
  const counts = Object.fromEntries(
    correctionFilters.map((f) => [
      f,
      rows.filter((r) => correctionMatches(r, f)).length,
    ]),
  ) as Record<CorrectionFilter, number>;
  const term = search.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      correctionMatches(r, filter) &&
      (!term ||
        [
          r.name,
          r.group,
          r.market,
          r.link.key,
          r.link.code,
          r.link.id,
          r.link.account,
          ...r.codes,
        ].some((k) => k.toLowerCase().includes(term))),
  );
  const priority = (r: (typeof rows)[number]) =>
    r.price === "인상 필요"
      ? 0
      : r.parent === "전환 필요"
        ? 1
        : r.options === "수정 필요"
          ? 2
          : r.price === "인하 필요"
            ? 3
            : 4;
  filtered.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      a.link.key.localeCompare(b.link.key) ||
      a.link.id.localeCompare(b.link.id),
  );
  const size = 30;
  return {
    checkedAt,
    counts,
    unlinkedCodes,
    total: filtered.length,
    page,
    size,
    rows: filtered.slice(page * size, (page + 1) * size),
  };
}
