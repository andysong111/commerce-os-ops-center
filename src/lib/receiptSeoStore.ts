import { checkReceiptCardScope, receiptCardReviewReason, receiptScopedCard, type ReceiptCardScope } from "./receiptSeoCardScope";
import { receiptMarketBudget, verifiedCycleChannels } from "./receiptSeoCycle";
import { readReceiptRoundMembership } from "./receiptSeoEnrollment";
import { verifiedMarketOnlyUploadJob } from "./shoplingMarketAutoResumePolicy";
import {
  readSeoPages as pages,
  readSeoIdPages as byIds,
} from "./seoStoragePages";
import { createSupabaseAdminClient } from "./supabase/admin";
import { readProductLaunchNormalizedItems } from "./productLaunchTrackerNormalizedStore";
import { productLaunchSeoMaterialReadiness } from "./productLaunchSeoMaterialReadiness";
import { buildProductLaunchStockStatusIndex, classifyProductLaunchStockAvailability, loadProductLaunchShoplingStockSnapshot, productLaunchStockBlockReason } from "./productLaunchStockAvailability";
import { normalizeSeoRequiredKeywords } from "./seoRequiredKeywords";
import { legacySeoRegistrationExclusion } from "./legacySeoRegistrationPolicy";
import { receiptOnSaleState, receiptOnSaleTargets } from "./receiptOnSaleCore";
import { readReceiptJournal } from "./receiptOnSaleStore";
import { loadMonthlyPriceStatus } from "./monthlyPriceStore";
import { purchaseRunDraftId } from "./monthlyPriceCore";
import {
  calculateSeoPortfolioCapacity,
  seoMarketCapacityInput,
  SEO_LISTING_EXPOSURE_DAYS,
  SEO_LISTING_COOLDOWN_DAYS,
  SEO_LISTING_MAX_ATTEMPTS,
} from "./seoListingLifecyclePolicy";
import { calculateSeoShoplingProductDbCapacity } from "./seoShoplingProductDbCapacity";
import {
  buildReceiptSeoReport,
  receiptSeoPriceReady,
  selectReceiptSeoOptionCosts,
  receiptSeoRecord,
  receiptExplicitUnits,
  type ReceiptSeoCard,
  type ReceiptSeoReport,
  type ReceiptSeoLine,
} from "./receiptSeoPortfolio";
import type { SeoRunJobContext } from "./seoRunJobServer";

type Row = Record<string, unknown>;
type CardScopeStatus = ReceiptCardScope & {reviewError?:string; warehouseReview?:ReceiptSeoCard["warehouseReview"]};
type Db = NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;
const text = (v: unknown) => String(v ?? "").trim();
const codes = (v: unknown) => (Array.isArray(v) ? v.map(text) : []);
const empty = (): ReceiptSeoReport => ({ rows: [], coveredItemIds: [] });

async function readIntake(db: Db, selected?: string, optionCodes?: string[]) {
  // The original receipt is the durable membership. Even a missing launch card or a later
  // failure cannot drop it. Read the later receipts too before accepting an older draft.
  const selectedReceipts = selected
    ? await readReceiptJournal(selected, true)
    : undefined;
  if (
    selectedReceipts &&
    !selectedReceipts.some((r) => receiptSeoRecord(r.result_snapshot).receiptId)
  )
    return [];
  const markedQuery = () => db
    .from("commerce_operation_runs")
    .select("source_event_id,receipt_draft:result_snapshot->>draftId")
    .eq("status", "SUCCEEDED")
    .eq("operation_type", "CHINA_ORDER_COMMITMENT_EVENT")
    .eq("source", "ops-center-internal-china-receipt")
    .eq("result_snapshot->>seoRotationIntakeVersion", "1");
  const marked = optionCodes
    ? await byIds(optionCodes, codes => markedQuery().in("result_snapshot->>barcode", codes), "source_event_id")
    : await pages(markedQuery, "source_event_id");
  const ids = new Set(marked.map((r) => purchaseRunDraftId(r.receipt_draft)));
  const legacyPreview = selected && !ids.has(selected) ? selected : undefined;
  if (selected) ids.add(selected);
  const drafts = new Map<string, Row[]>();
  for (const id of ids) {
    const rows =
      id === selected && selectedReceipts
        ? selectedReceipts
        : await readReceiptJournal(id, true);
    for (const row of rows) {
      const result = receiptSeoRecord(row.result_snapshot);
      if (result.actualOrderEvidenceReconciled === true && !result.receiptId)
        continue;
      const list = drafts.get(id) ?? [];
      list.push(row);
      drafts.set(id, list);
    }
  }
  const lines: ReceiptSeoLine[] = [];
  for (const [draftId, rows] of drafts) {
    const months = new Set(
      rows.map((r) => text(receiptSeoRecord(r.result_snapshot).cycleMonth)),
    );
    if (months.size !== 1) throw new Error("입고 원장의 차시 월을 확인하세요.");
    const targets = receiptOnSaleTargets(draftId, rows).filter(target => !optionCodes || optionCodes.includes(target.barcode));
    const [logs, price] = await Promise.all([
      readReceiptJournal(draftId, false),
      loadMonthlyPriceStatus([...months][0], draftId),
    ]);
    const keepIds = price.items
      .filter((i) => i.state === "HELD" && !i.plan && !i.error_code)
      .map((i) => i.id);
    const audits = await byIds(
      keepIds,
      (ids) =>
        db
          .from("commerce_monthly_price_audit")
          .select("id,item_id,evidence")
          .in("item_id", ids)
          .eq("event", "LEGACY_GROUP_UNRESOLVED_HELD"),
      "id",
    );
    const confirmed = new Set(
      audits
        .filter((r) => {
          const e = receiptSeoRecord(r.evidence);
          return (
            e.action === "KEEP_CURRENT_PRICE" &&
            e.policy === price.run?.policy_version &&
            e.sourceHash === price.run?.source_hash
          );
        })
        .map((r) => text(r.item_id)),
    );
    const pricePlans = new Map(price.items.filter(i => i.plan?.fingerprint && ["VERIFIED", "RESENDING"].includes(i.state))
      .map(i => [i.id, i.plan!.fingerprint]));
    const savedPricePlans = new Map<string, string>();
    for (const audit of await byIds([...pricePlans.keys()], ids => db.from("commerce_monthly_price_audit")
      .select("id,item_id,evidence").in("item_id", ids).eq("event", "SHOPLING_READBACK_VERIFIED"), "id")) {
      const fingerprint = text(receiptSeoRecord(audit.evidence).fingerprint);
      if (fingerprint && pricePlans.get(text(audit.item_id)) === fingerprint)
        savedPricePlans.set(text(audit.item_id), fingerprint);
    }
    const {manualSaleBarcodes} = await import("./receiptManualStore");
    const manualSales = await manualSaleBarcodes(draftId);
    const events = logs.map((r) => receiptSeoRecord(r.input_snapshot));
    for (const target of targets) {
      const cost = price.run?.source_snapshot.costs.find(c => c.barcode === target.barcode);
      const originals = rows.map(r => receiptSeoRecord(r.result_snapshot)).filter(r => r.barcode === target.barcode && r.receiptId === target.receiptId);
      const original = originals.length === 1 ? originals[0] : {};
      const physicalCost = receiptSeoRecord(original.receiptCost);
      const listings = price.items.flatMap(i => /^\d+$/.test(i.goods_key) && i.candidate.pricingBasis === "RECEIVED_COST" ?
        i.candidate.options.filter(o => o.barcode === target.barcode && o.currentCostKrw === cost?.unitCostKrw)
          .map(o => ({ goodsKey: i.goods_key, unitsPerOrder: o.unitsPerOrder })) : []);
      lines.push({
        ...target,
        model: text(physicalCost.modelNumber),
        supplierOption: text(physicalCost.optionName),
        optionBarcodeNo: text(receiptSeoRecord(original.receiptLocation).catalogBarcode),
        draftId,
        legacyPreview: draftId === legacyPreview,
        goodsKeys: price.items
          .filter(
            (i) =>
              /^\d+$/.test(i.goods_key) &&
              i.candidate.options.some((o) => o.barcode === target.barcode),
          )
          .map((i) => i.goods_key),
        costVerified: !!cost && cost.draftId === draftId && cost.quantity === target.quantity && cost.receiptIds.includes(target.receiptId) &&
          ["CONFIRMED_RECEIPT_AND_CLOSED_COST","CONFIRMED_PHYSICAL_AND_ORDER_COST"].includes(cost.provenance),
        priceReady: receiptSeoPriceReady(target, draftId, price, confirmed, savedPricePlans),
        registrationCost: cost ? {unitCostKrw: cost.unitCostKrw, listings} : undefined,
        saleReady:
          manualSales.has(target.barcode) || receiptOnSaleState(target, undefined, events).state === "ACCEPTED",
      });
    }
  }
  return lines;
}

export async function loadReceiptSeoOptionCosts(codes: string[], previousKeys: string[], draftId?: string, explicitUnits?: Record<string,number>) {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("입고 가격 원장을 연결할 수 없습니다.");
  return selectReceiptSeoOptionCosts(codes, previousKeys, await readIntake(db, draftId, codes), draftId, explicitUnits);
}

async function readCardScopes(db: Db, owner: string, draftId: string, lines: ReceiptSeoLine[]) {
  const rows = await pages(() => db.from("commerce_operation_runs").select("id,status,source_event_id,input_snapshot,result_snapshot,updated_at")
    .eq("operation_type","RECEIPT_SEO_CARD_APPROVAL").eq("source","ops-center-receipt-seo")
    .eq("correlation_id","receipt-seo-approval:"+owner+":"+draftId).in("status",["SUCCEEDED","AWAITING_APPROVAL"]),"id");
  const scopes = new Map<string,CardScopeStatus>();
  for (const row of rows) {
    const scope = row.input_snapshot as ReceiptCardScope;
    if (!scope?.options?.length || scopes.has(scope.itemId) ||
        row.source_event_id !== "receipt-seo-approval:"+owner+":"+draftId+":"+scope.itemId)
      throw Error("입고 회차별 출시 승인 기록을 확인하세요.");
    const projection = await byIds(scope.options.map(o=>o.optionBarcodeNo), ids => db.from("option_bcode_projection_ledger").select("option_barcode_no,b_code").in("option_barcode_no",ids),"option_barcode_no");
    try {
      const barcodes = new Map(projection.map(r=>[text(r.b_code),text(r.option_barcode_no)]));
      checkReceiptCardScope(scope,owner,draftId,lines,barcodes);
      const timing = text(receiptSeoRecord(row.result_snapshot).registrationTiming);
      const warehouseReview = row.status === "AWAITING_APPROVAL" && timing === "final_review"
        ? {revision:text(row.updated_at),options:scope.options.map(o=>o.label+" "+o.quantity+"개")} : undefined;
      const reviewError = receiptCardReviewReason(scope,text(row.status),timing);
      scopes.set(scope.itemId,{...scope,reviewError,warehouseReview});
    } catch(error) {
      scopes.set(scope.itemId,{...scope,reviewError:error instanceof Error ? error.message : "회차 승인 근거 확인 필요"});
    }
  }
  return scopes;
}

export async function loadReceiptCardScope(owner:string,draftId:string,itemId:string) {
  const db = await createSupabaseAdminClient();
  if (!db) throw Error("입고 출시 승인 기록 연결을 확인하세요.");
  const {data,error}=await db.from("commerce_operation_runs").select("id").eq("source_event_id","receipt-seo-approval:"+owner+":"+draftId+":"+itemId).maybeSingle();
  if(error)throw Error("입고 출시 승인 조회 실패");
  if(!data)return undefined;
  const scope=(await readCardScopes(db,owner,draftId,await readIntake(db,draftId))).get(itemId);
  if(!scope)throw Error("승인 원장의 차시·출처를 확인하세요.");
  if(scope.reviewError)throw Error(scope.reviewError);
  return scope;
}

export async function confirmWarehouseOptions(context:SeoRunJobContext, draftId:string, itemId:string, revision:string) {
  const db = await createSupabaseAdminClient();
  if (!db || !itemId || !revision) throw Error("확인할 차시와 출시 카드를 선택하세요.");
  const owner = context.identity.userId;
  const source = "receipt-seo-approval:"+owner+":"+draftId+":"+itemId;
  const approval = () => db.from("commerce_operation_runs").select("id,status,result_snapshot,updated_at")
    .eq("source_event_id",source).eq("source","ops-center-receipt-seo").eq("operation_type","RECEIPT_SEO_CARD_APPROVAL")
    .eq("correlation_id","receipt-seo-approval:"+owner+":"+draftId).maybeSingle();
  const existing = await approval();
  if (existing.error || !existing.data) throw Error("원래 창고 확인 요청을 찾을 수 없습니다.");
  const original = receiptSeoRecord(existing.data);
  const result = receiptSeoRecord(original.result_snapshot);
  if (original.status === "SUCCEEDED" && result.warehouseReviewRevision === revision) return;
  const {rows} = await readReceiptSeoReport(context,draftId);
  const target = rows.filter(row=>row.itemId===itemId);
  if (!target.length || target.some(row=>row.warehouseReview?.revision !== revision) ||
      original.status !== "AWAITING_APPROVAL" || original.updated_at !== revision || result.registrationTiming !== "final_review") {
    throw Error("입고 옵션이나 확인 요청이 변경됐습니다. 화면을 새로고침하세요.");
  }
  const now = new Date().toISOString();
  const saved = await db.from("commerce_operation_runs").update({status:"SUCCEEDED",updated_at:now,finished_at:now,
    result_snapshot:{...result,registrationTiming:"warehouse_confirmed",warehouseReviewRevision:revision,
      warehouseConfirmedAt:now,warehouseConfirmedBy:owner}})
    .eq("id",text(original.id)).eq("source_event_id",source).eq("status","AWAITING_APPROVAL").eq("updated_at",revision);
  if (saved.error) throw Error("창고 확인 결과를 저장하지 못했습니다.");
  const checked = await approval();
  const readback = receiptSeoRecord(checked.data);
  if (checked.error || readback.status !== "SUCCEEDED" || receiptSeoRecord(readback.result_snapshot).warehouseReviewRevision !== revision)
    throw Error("창고 확인 저장 결과를 다시 조회하세요.");
}

export async function readReceiptSeoReport(
  context: SeoRunJobContext,
  selected?: string,
): Promise<ReceiptSeoReport> {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("입고 SEO 저장소 연결을 확인하세요.");
  const draftId =
    selected === undefined ? undefined : purchaseRunDraftId(selected);
  const lines = await readIntake(db, draftId);
  if (!lines.length) return empty();
  const targetCodes = new Set(
    lines
      .filter((l) => !draftId || l.draftId === draftId)
      .map((l) => l.barcode),
  );
  const owner = context.identity.userId,
    now = new Date();
  const ownerRows = (table: string, fields: string) =>
    db.from(table).select(fields).eq("owner_id", owner);
  const summaries = await pages(
    () =>
      ownerRows(
        "product_launch_items",
        "item_id,barcode,option_barcodes,shopling_upload_status,market_registration_status",
      ).is("archived_at", null),
    "item_id",
  );
  const approvals = draftId ? await readCardScopes(db,owner,draftId,lines) : new Map<string,CardScopeStatus>();
  const scope = (r: Row) => approvals.get(text(r.item_id))?.options.map(o=>o.barcode) ?? [text(r.barcode), ...codes(r.option_barcodes)];
  const selectedCards = summaries.filter((r) =>
    scope(r).some((b) => targetCodes.has(b)),
  );
  // Include cards sharing a sibling barcode so an ambiguous option can't slip through.
  const siblings = new Set(selectedCards.flatMap(scope));
  const matches = summaries.filter((r) =>
    scope(r).some((b) => siblings.has(b)),
  );
  const ids = matches.map((r) => text(r.item_id));
  const scoped = (table: string, fields: string, sort: string) =>
    byIds(
      ids,
      (batch) => ownerRows(table, fields).in("launch_item_id", batch),
      sort,
    );
  const items: Row[] = [];
  for (let i = 0; i < ids.length; i += 40) {
    const batch = await readProductLaunchNormalizedItems(
      context.config,
      owner,
      ids.slice(i, i + 40),
    );
    items.push(...batch.map(receiptSeoRecord));
  }
  const byId = new Map(items.map((r) => [text(r.id), r]));
  const stock = draftId ? await loadProductLaunchShoplingStockSnapshot()
    .then(buildProductLaunchStockStatusIndex,()=>null) : null;
  const cards: ReceiptSeoCard[] = matches.map((row) => {
    const id = text(row.item_id),
      approval = approvals.get(id),
      original = byId.get(id) ?? {},
      cardMismatch = approval && (original.modelNumber!==approval.model || original.productName!==approval.productName),
      approvalError = approval?.reviewError || (cardMismatch ? "회차 승인과 현재 출시 카드의 상품 정보가 다릅니다." : ""),
      item = receiptScopedCard(original,approvalError ? undefined : approval);
    const material = productLaunchSeoMaterialReadiness(item);
    let materialError = material.errors[0] || "";
    if (draftId && !materialError) {
      materialError = stock ? productLaunchStockBlockReason(classifyProductLaunchStockAvailability(item,stock,!!approval && !approvalError))
        : "판매상태 원장 확인 대기";
      if (!materialError) {
        try { normalizeSeoRequiredKeywords({titleKeywords:item.requiredTitleKeywords,searchKeywords:item.requiredSearchKeywords}); }
        catch(error) { materialError = error instanceof Error ? error.message : "상품 필수 키워드 확인 필요"; }
      }
    }
    const exclusion = legacySeoRegistrationExclusion(item,!!approval);
    const goodsKeys = Object.values(receiptSeoRecord(item.shoplingProducts))
      .map((r) => text(receiptSeoRecord(r).goodsKey))
      .filter(Boolean);
    return {
      id,
      codes: scope(row).filter(Boolean),
      explicitUnits: receiptExplicitUnits(item),
      model: text(item.modelNumber),
      name: text(item.productName),
      materialError,
      approvedForReceipt: Boolean(approval && !approvalError),
      excluded: approvalError || exclusion.reason,
      warehouseReview: cardMismatch ? undefined : approval?.warehouseReview,
      priorUpload:
        [row.shopling_upload_status, row.market_registration_status].some(
          (s) => !!s && s !== "미시작",
        ) ||
        (Array.isArray(item.shoplingRegistrationHistory) &&
          item.shoplingRegistrationHistory.length > 0),
      goodsKeys,
    };
  });
  const evidenceKeys = [
    ...new Set([
      ...lines
        .filter((l) => siblings.has(l.barcode))
        .flatMap((l) => l.goodsKeys ?? []),
      ...cards.flatMap((c) => c.goodsKeys),
    ]),
  ];
  const listings = async (table: string, fields: string, sort: string) => {
    const [direct, byKey] = await Promise.all([
      scoped(table, fields, sort),
      byIds(
        evidenceKeys,
        (batch) => ownerRows(table, fields).in("goods_key", batch),
        sort,
      ),
    ]);
    return [
      ...new Map([...direct, ...byKey].map((r) => [text(r[sort]), r])).values(),
    ];
  };
  const [
    jobs,
    lifecycle,
    ledger,
    registry,
    isolations,
    marketRows,
    dbRows,
    policies,
  ] = await Promise.all([
    scoped(
      "seo_run_jobs",
      "run_id,launch_item_id,run_created_at,updated_at,input_payload,status,registration_status,registration_job_id,registration_payload,archived_at",
      "run_id",
    ),
    listings(
      "seo_listing_lifecycle_records",
      "id,launch_item_id,market_account_key,state,attempt_count,goods_key,current_run_id,live_started_at,last_verified_live_at,sales_count_during_attempt,next_eligible_at,exposure_verified,requires_review,evidence",
      "id",
    ),
    listings(
      "shopling_market_pipeline_ledger",
      "goods_key,profile,launch_item_id,status,market_status",
      "goods_key",
    ),
    listings(
      "shopling_product_group_registry",
      "goods_key,launch_item_id,product_group_key,product_group_label,shopling_status",
      "goods_key",
    ),
    byIds(
      ids,
      (batch) =>
        ownerRows("seo_listing_lifecycle_isolations", "launch_item_id")
          .in("launch_item_id", batch)
          .eq("active", true),
      "launch_item_id",
    ),
    pages(
      () => ownerRows("seo_market_account_capacities", "*"),
      "market_account_key",
    ),
    pages(
      () => ownerRows("seo_shopling_product_db_capacities", "*"),
      "owner_id",
    ),
    pages(
      () =>
        ownerRows(
          "seo_listing_rotation_policies",
          "exposure_days,cooldown_days,max_attempts",
        ),
      "owner_id",
    ),
  ]);
  const uploadIds = [
    ...new Set(
      jobs
        .filter((j) => j.registration_status === "success")
        .map((j) => text(j.registration_job_id))
        .filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
    ),
  ];
  const uploads = await byIds(
    uploadIds,
    (batch) =>
      ownerRows(
        "product_launch_upload_jobs",
        "id,launch_item_id,status,result,payload",
      ).in("id", batch),
    "id",
  );
  const verifiedUploads = new Map(
    uploads.flatMap((upload) => {
      const proof = verifiedMarketOnlyUploadJob(upload);
      return proof
        ? [
            [
              proof.jobId,
              {
                itemId: text(upload.launch_item_id),
                goodsKeys: proof.goodsKeys,
                channels: draftId && jobs.some(j=>j.registration_job_id===upload.id && j.run_id===receiptSeoRecord(upload.payload).receiptRunId && receiptSeoRecord(j.input_payload).receiptDraftId===draftId) ? verifiedCycleChannels(receiptSeoRecord(upload.payload),receiptSeoRecord(upload.result),draftId) : undefined,
              },
            ] as const,
          ]
        : [];
    }),
  );
  const policy = policies[0];
  const matchesPolicy =
    !policy ||
    (policy.exposure_days === SEO_LISTING_EXPOSURE_DAYS &&
      policy.cooldown_days === SEO_LISTING_COOLDOWN_DAYS &&
      policy.max_attempts === SEO_LISTING_MAX_ATTEMPTS);
  const market = calculateSeoPortfolioCapacity(
    marketRows.map(seoMarketCapacityInput),
    now,
  );
  const productDb = calculateSeoShoplingProductDbCapacity(dbRows[0], now);
  const marketAt =
    marketRows
      .filter((r) => r.required_for_auto_batch !== false)
      .map((r) => text(r.observed_at))
      .filter(Boolean)
      .sort()[0] || now.toISOString();
  const productAt = text(dbRows[0]?.observed_at) || now.toISOString();
  const dispatchBudget = {
    ...receiptMarketBudget(market, productDb, marketAt, productAt, !!draftId),
    productLimit: productDb.blocked ? 0 : productDb.safeNewProductCount,
    productObservedAt: productAt,
  };
  const reservations = await pages(
    () =>
      ownerRows(
        "shopling_market_auto_orchestrations",
        "id,run_ids,state,created_at,completed_at,result",
      ),
    "id",
  );
  function reserved(observedAt: string, newCodes: boolean) {
    const after = Date.parse(observedAt);
    return reservations.reduce((count, r) => {
      if (newCodes && receiptSeoRecord(r.result).mode === "market_only")
        return count;
      const terminal = [
        "completed",
        "completed_with_exceptions",
        "cancelled",
        "exception",
      ].includes(text(r.state));
      if (terminal && Date.parse(text(r.completed_at || r.created_at)) < after)
        return count;
      const jobCount = codes(r.run_ids).length;
      const productCount = receiptSeoRecord(r.result).productReservationCount;
      return (
        count +
        (newCodes &&
        typeof productCount === "number" &&
        Number.isInteger(productCount) &&
        productCount >= 0 &&
        productCount <= jobCount
          ? productCount
          : jobCount)
      );
    }, 0);
  }
  const report = buildReceiptSeoReport({
    owner,
    draftId,
    cards,
    lines,
    jobs,
    lifecycle,
    ledger,
    registry,
    verifiedUploads,
    enrolled: draftId && uploadIds.length ? await readReceiptRoundMembership(db,owner,draftId) : undefined,
    isolatedIds: new Set(isolations.map((r) => text(r.launch_item_id))),
    marketSlots: matchesPolicy
      ? dispatchBudget.marketLimit - reserved(dispatchBudget.marketObservedAt, false)
      : 0,
    productSlots: matchesPolicy
      ? dispatchBudget.productLimit - reserved(productAt, true)
      : 0,
    now,
  });
  return { ...report, dispatchBudget };
}
