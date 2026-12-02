import { createHash, randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { receiptRecord } from "./internalChinaReceiptFollowupCore";
import { purchaseRunDraftId } from "./monthlyPriceCore";
import { archivedReceiptPopup, receiptOnSaleProof, receiptOnSaleState, receiptOnSaleTargets } from "./receiptOnSaleCore";
import { loadAuthoritativeInventoryStockReport } from "./inventoryStockAuthoritativeReport";
import { loadLatestInventoryStockEstimates } from "./inventoryStockEstimateBaselines";
import { requireProductMasterInventoryIdentity } from "./productMasterInventoryIdentity";
import { normalizeShoplingStockSyncInput, SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE, storeInventoryOperation } from "./inventoryStockControl";
import { planShoplingGoodsKeyTransmission } from "./shopling/shoplingGoodsKeyTransmission";
import { prepareShoplingStockBatch } from "./shopling/shoplingStockBatchService";
import { loadIndexedShoplingGoodsKeys } from "./shopling/shoplingBcodeIndex";
import { readMonthlyLiveProduct } from "./monthlyPriceShopling";

const preflightType = "RECEIPT_ONSALE_PREFLIGHT";
const receiptType = "CHINA_ORDER_COMMITMENT_EVENT";
export async function readReceiptJournal(draftId: string | undefined, receipts: boolean, jobId?: string) {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("입고 원장 연결을 확인하세요.");
  const all: Record<string, unknown>[] = [];
  for (let offset = 0; ; offset += 400) {
    // Stock writes mirror the complete input in result_snapshot. Consumers only use the input.
    const q = db.from("commerce_operation_runs").select(receipts ? "input_snapshot,result_snapshot,started_at" : "input_snapshot").eq("status", "SUCCEEDED");
    if (!receipts && !draftId) throw new Error("판매중 전송 차시가 필요합니다.");
    const query = receipts ? q.eq("operation_type", receiptType).eq("source", "ops-center-internal-china-receipt")
      : q.eq("correlation_id", "receipt-onsale:" + draftId).in("operation_type", [SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE, preflightType]);
    if (receipts && draftId) query.eq("result_snapshot->>draftId", draftId);
    if (jobId) query.eq("input_snapshot->>jobId", jobId);
    const { data, error } = await query.order("source_event_id").range(offset, offset + 399);
    if (error || !Array.isArray(data)) throw new Error("이번 차시의 입고·전송 원장을 읽지 못했습니다.");
    all.push(...data);
    if (data.length < 400) break;
  }
  if (!receipts) return all;
  const vouchers = all.map(row=>receiptRecord(row.result_snapshot)).filter(row=>row.pricingVoucherHash);
  if (!vouchers.length) return all;
  const { readInboundRecord,postedId } = await import("./confirmedInboundVoucherStore");
  const verified = new Map<string, unknown>();
  for (const id of new Set(vouchers.map(row=>String(row.draftId)))) {
    const posted = await readInboundRecord(postedId(id));
    if (posted?.fingerprint) verified.set(id,posted.hash);
  }
  return all.filter(row => {
    const event = receiptRecord(row.result_snapshot);
    return !event.pricingVoucherHash || verified.get(String(event.draftId)) === event.pricingVoucherHash;
  });
}
async function loadState(refreshTail: boolean, targets: ReturnType<typeof receiptOnSaleTargets>, events: Record<string, unknown>[]) {
  const [report, estimates] = targets.length ? await Promise.all([
    loadAuthoritativeInventoryStockReport({ refreshTail }).then(result => result.report).catch(() => undefined),
    loadLatestInventoryStockEstimates(targets.map(target => target.barcode)).catch(() => undefined),
  ]) : [];
  const rows = targets.map(target => receiptOnSaleState(target, estimates ? report : undefined, events, estimates?.get(target.barcode)));
  return { rows, report };
}
export async function readReceiptOnSaleStatus(draftId: unknown, refreshTail = false) {
  const id = purchaseRunDraftId(draftId);
  const [receipts, logs] = await Promise.all([readReceiptJournal(id, true), readReceiptJournal(id, false)]);
  const { rows } = await loadState(refreshTail, receiptOnSaleTargets(id, receipts), logs.map(r => receiptRecord(r.input_snapshot)));
  return rows;
}
export async function assertReceivedOptionsTransmitted(draftId: string, barcodes: string[], goodsKey?: string) {
  if (goodsKey) {
    const {confirmedManualSale} = await import('./receiptManualStore');
    if (!await confirmedManualSale(draftId,goodsKey,barcodes)) throw new Error("MONTHLY_PRICE_ONSALE_REQUIRED");
    return;
  }
  const [receipts, logs] = await Promise.all([readReceiptJournal(draftId, true), readReceiptJournal(draftId, false)]);
  const events = logs.map(row => receiptRecord(row.input_snapshot));
  const accepted = new Set(receiptOnSaleTargets(draftId, receipts)
    .filter(target => receiptOnSaleState(target, undefined, events).state === "ACCEPTED")
    .map(target => target.barcode));
  if (!barcodes.length || barcodes.some(code => !accepted.has(code))) throw new Error("MONTHLY_PRICE_ONSALE_REQUIRED");
}
// Only the caller still awaiting this HTTP response holds the original random key.
// A new click or page load cannot use it to issue a second extension START.
function originalClaim(events: Record<string, unknown>[], jobId: unknown, attemptHash: string) {
  if (!attemptHash) return null;
  const original = events.find(event => event.jobId === jobId && receiptRecord(event.evidence).attemptHash === attemptHash);
  if (!original) return null;
  if (original.outcome === "PREFLIGHT_HELD") return { job: null, message: String(original.message) };
  if (original.outcome !== "STARTED" || events.some(event => event.jobId === jobId && ["SUCCEEDED", "FAILED", "UNCERTAIN"].includes(String(event.outcome))))
    throw new Error("기존 판매중 전송 결과를 확인하세요.");
  const job = receiptRecord(receiptRecord(original.evidence).dispatchJob);
  if (job.jobId !== jobId || job.barcode !== original.barcode || job.desiredStatus !== "ON_SALE" || !job.stockBatchPlan ||
      !(Date.now() - Date.parse(String(original.occurredAt)) < 10 * 60_000))
    throw new Error("기존 판매중 전송 계획의 유효시간 또는 대상 확인이 필요합니다.");
  return { job, message: "" };
}
export async function claimReceiptOnSale(input: unknown, jobId: unknown, reviewOnly = false, attemptId?: unknown) {
  if (typeof jobId !== "string" || !jobId) throw new Error("입고 B코드의 전송 작업을 확인하세요.");
  if (attemptId !== undefined && (typeof attemptId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(attemptId)))
    throw new Error("판매중 전송 계획 요청을 확인하세요.");
  const attemptHash = typeof attemptId === "string" ? createHash("sha256").update(attemptId).digest("hex") : "";
  const draftId = purchaseRunDraftId(input);
  const [receipts, logs] = await Promise.all([readReceiptJournal(draftId, true), readReceiptJournal(draftId, false)]);
  const targets = receiptOnSaleTargets(draftId, receipts).filter(target => target.jobId === jobId);
  const events = logs.map(r => receiptRecord(r.input_snapshot));
  const replay = targets.length ? originalClaim(events, jobId, attemptHash) : null;
  if (replay) return replay;
  const { rows, report } = await loadState(true, targets, events);
  const target = rows.find(r => r.jobId === jobId);
  if (!target || !(reviewOnly ? target.canRecheck : target.canStart)) throw new Error(target?.message || "이번 차시의 입고 대상이 변경됐습니다.");
  const starts = events.filter(e => e.outcome === "STARTED");
  if (starts.some(start => !events.some(e => e.jobId === start.jobId && ["SUCCEEDED","FAILED","UNCERTAIN"].includes(String(e.outcome))))) {
    throw new Error("이 차시에서 진행 중인 전송의 접수 결과를 먼저 확인하세요.");
  }
  const row = report?.rows.find(r => r.barcode === target.barcode);
  const receipt = targets.find(item => item.jobId === target.jobId)!;
  const receivedAt = new Date(receipt.receivedAt).toISOString();
  const correlationId = "receipt-onsale:" + draftId;
  let prepared, expected, job;
  try {
    const identity = row ?? await requireProductMasterInventoryIdentity(target.barcode, "warehouseLocation");
    if (identity.barcode !== target.barcode || !identity.productKind || (identity.productKind === "SINGLE" && !identity.modelNo))
      throw new Error("상품 마스터에서 B코드와 모델을 확인해 주세요.");
    job = { jobId: target.jobId, barcode: target.barcode, modelNo: identity.modelNo, productName: identity.productName || target.barcode,
      productKind: identity.productKind, desiredStatus: "ON_SALE" as const,
      ...(target.stockBasis === "PHYSICAL_RECEIPT" ? { inventoryQuantityKnown: false, manualStatusOnly: true } : { exactInventoryQuantity: row!.exactInventoryQuantity }),
      goodsKeys: row?.goodsKeys ?? [], resetAt: row?.resetAt ?? receivedAt, desiredSince: row?.desiredSince ?? receivedAt, operationalQueue: true, inboundAutoOnSale: true };
    const productKind = job.productKind;
    for (;;) {
      try {
        prepared = await prepareShoplingStockBatch([job]);
        break;
      } catch (error) {
        const missing = error instanceof Error && /^SHOPLING_STOCK_BATCH_PRODUCT_MISSING:(\d+)$/.exec(error.message)?.[1];
        if (!missing || !job.goodsKeys.includes(missing) || (await loadIndexedShoplingGoodsKeys(job.barcode)).includes(missing) ||
            (await readMonthlyLiveProduct(missing)).length !== 0) throw error;
        // Only an obsolete supplemental key can be dropped. Rebuild the entire signed plan.
        job.goodsKeys = job.goodsKeys.filter(key => key !== missing);
      }
    }
    expected = prepared.products.filter(p => p.productSaleStatus !== "E").flatMap(p => {
      if (p.finalizeBarcode !== target.barcode || p.parentDesiredStatus !== "ON_SALE") throw new Error("입고 B코드와 최종 판매중 전송 대상이 일치하지 않습니다.");
      if ("catalogBarcode" in identity && identity.catalogBarcode && identity.catalogBarcode !== target.barcode && productKind === "OPTION") {
        const selected = p.options.filter(option => option.barcode === target.barcode);
        const normalize = (label: unknown) => String(label ?? "").normalize("NFKC").trim().replace(/\s*:\s*/g, ":").toLowerCase();
        const choices = selected.length === 1 ? selected[0].selection : [];
        const optionName = normalize(identity.optionName);
        if (!optionName || choices.length !== 1 || ![normalize(choices[0].value), normalize(choices[0].title + ":" + choices[0].value)].includes(optionName))
          throw new Error("현재 창고 위치의 옵션과 샵플링 옵션을 대조해 주세요. " + target.barcode + " · " + identity.optionName + " · " + p.goodsKey);
      }
      const plan = planShoplingGoodsKeyTransmission(productKind, { goodsKey: p.goodsKey, optionCount: p.options.length });
      const keys = [plan.transmissionKind + ":" + p.goodsKey];
      if (plan.transmissionKind === "OPTION_SEND") keys.push("PRODUCT_SALE_STATUS_SEND:" + p.goodsKey);
      return keys;
    });
    if (!expected.length) throw new Error("전송할 판매 상품이 없습니다. 종료 상품과 B코드 매핑을 확인하세요.");
    const keys = new Set(expected.map(entry => entry.split(":")[1]));
    for (const start of starts) {
      if (events.some(e => e.jobId === start.jobId && e.outcome === "SUCCEEDED")) continue;
      const priorKeys = receiptRecord(start.evidence).expected;
      if (!Array.isArray(priorKeys) || priorKeys.some(entry => keys.has(String(entry).split(":")[1])))
        throw new Error("같은 샵플링 상품의 이전 전송 접수 확인 필요 · " + start.barcode);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Shopling 상품·옵션 확인 필요";
    if (!reviewOnly || target.message !== message) await storeInventoryOperation({ operationType: preflightType, correlationId, sourceEventId: "receipt-onsale-check:" + target.jobId + ":" + (attemptHash || randomUUID()),
      snapshot: { jobId, barcode: target.barcode, outcome: "PREFLIGHT_HELD", occurredAt: new Date().toISOString(), message, evidence: { attemptHash } } });
    return { job: null, message };
  }
  if (reviewOnly) {
    await storeInventoryOperation({ operationType: preflightType, correlationId, sourceEventId: "receipt-onsale-check:" + target.jobId + ":" + randomUUID(),
      snapshot: { jobId, barcode: target.barcode, outcome: "PREFLIGHT_READY", occurredAt: new Date().toISOString(), message: "상품 연결 확인 완료" } });
    return { job: null, message: "상품 연결 확인 완료 · 전송 대기" };
  }
  const dispatchJob = { ...job, receiptDraftId: draftId, stockBatchPlan: prepared.items[0].stockBatchPlan };
  const snapshot = normalizeShoplingStockSyncInput({ ...job, eventId: job.jobId + ":start", outcome: "STARTED", occurredAt: new Date().toISOString(),
    message: "입고 판매중 전송 시작", evidence: { expected, receiptId: target.receiptId, stockBasis: target.stockBasis, draftId,
      ...(attemptHash ? { attemptHash, dispatchJob } : {}) } });
  // Two concurrent tabs observing the same journal length compete for ONE slot,
  // even when requesting different barcodes. A lost response never permits replay.
  const stored = await storeInventoryOperation({ operationType: SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE,
    correlationId, sourceEventId: correlationId + ":dispatch:" + starts.length, snapshot });
  if (stored.duplicate) {
    if (attemptHash) {
      const journal = await readReceiptJournal(draftId, false);
      const winner = originalClaim(journal.map(row => receiptRecord(row.input_snapshot)), jobId, attemptHash);
      if (winner) return winner;
    }
    throw new Error("다른 창에서 이미 전송을 시작했습니다. 기존 접수 결과를 확인하세요.");
  }
  return { job: dispatchJob, message: "" };
}

export async function finishReceiptOnSale(input: unknown, raw: Record<string, unknown>, originalOccurredAt?: string) {
  const draftId = purchaseRunDraftId(input);
  if (typeof raw.jobId !== "string" || !raw.jobId) throw new Error("원래 전송 작업번호를 확인하세요.");
  const receivedAt = Date.now();
  const events = (await readReceiptJournal(draftId, false, raw.jobId)).map(r => receiptRecord(r.input_snapshot));
  const start = events.find(e => e.outcome === "STARTED" && e.jobId === raw.jobId);
  if (!start || start.barcode !== raw.barcode || !["SUCCEEDED","UNCERTAIN","FAILED"].includes(String(raw.outcome))) throw new Error("원래 전송과 결과가 일치하지 않습니다.");
  if (raw.holdDetached && !(Date.now() - Date.parse(String(start.occurredAt)) >= 31 * 60_000)) throw new Error("진행 중인 전송의 결과를 기다려 주세요.");
  const proof = receiptRecord(raw.evidence);
  const expected = receiptRecord(start.evidence).expected;
  const accepted = raw.outcome === "SUCCEEDED" && Array.isArray(expected) && receiptOnSaleProof(proof, expected, String(start.jobId));
  const prior = events.find(e => e.jobId === raw.jobId && e.outcome === "SUCCEEDED");
  if (prior) return { outcome: "SUCCEEDED", message: "Shopling 전송 접수 확인" };
  if (raw.receiptDelivery === true && !accepted) throw new Error("계획 전체의 원본 접수 영수증 확인 필요");
  const outcome = accepted ? "SUCCEEDED" : raw.outcome === "FAILED" ? "FAILED" : "UNCERTAIN";
  const message = accepted ? "Shopling 전송 접수 확인" : raw.outcome === "SUCCEEDED" ? "계획 전체의 원본 접수 영수증 확인 필요" : String(raw.message || "원래 전송 결과 확인 필요");
  const event = normalizeShoplingStockSyncInput({ ...start, outcome, message, occurredAt: originalOccurredAt ?? new Date().toISOString(),
    eventId: start.jobId + ":" + outcome, evidence: { ...proof, stockPlanComplete: accepted,
      ...(accepted && Number.isSafeInteger(raw.finishedAt) ? { workerFinishedAt: raw.finishedAt, opsReceivedAt: receivedAt } : {}) } });
  const operation = { operationType: SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE,
    correlationId: "receipt-onsale:" + draftId, sourceEventId: event.eventId, snapshot: event };
  const stored = await storeInventoryOperation(operation);
  const workerArchived = outcome === "UNCERTAIN" && !!archivedReceiptPopup(start, event);
  // A browser timeout can have occupied the original UNCERTAIN row before the native worker ended.
  if (stored.duplicate && workerArchived && !events.some(row => row.jobId === event.jobId && archivedReceiptPopup(start, row))) {
    await storeInventoryOperation({ ...operation, sourceEventId: event.jobId + ":archived-popup" });
  }
  return { outcome, message, workerArchived };
}

// Old validators discarded the completion flag but retained the extension's original
// receipts. Only reconstruct that specific rejected success, after replaying its signed plan.
export async function reconcileReceiptOnSale(input: unknown) {
  const draftId = purchaseRunDraftId(input);
  const events = (await readReceiptJournal(draftId, false)).map(r => receiptRecord(r.input_snapshot));
  const recovered: string[] = [];
  for (const event of events) {
    if (event.outcome !== "UNCERTAIN" || event.message !== "계획 전체의 원본 접수 영수증 확인 필요" ||
        events.some(r => r.jobId === event.jobId && ["SUCCEEDED", "FAILED"].includes(String(r.outcome)))) continue;
    const start = events.find(r => r.jobId === event.jobId && r.barcode === event.barcode && r.outcome === "STARTED");
    const plan = receiptRecord(start?.evidence);
    const original = receiptRecord(event.evidence);
    if (plan.draftId !== draftId || !Array.isArray(plan.expected) || original.code !== "SHOPLING_HF102_MARKET_PLAN_ACCEPTED" ||
        original.responsibilityReceiptAccepted !== true) continue;
    const evidence = { ...original, stockPlanComplete: true };
    if (!receiptOnSaleProof(evidence, plan.expected, String(event.jobId))) continue;
    const result = await finishReceiptOnSale(draftId, { jobId: event.jobId, barcode: event.barcode, outcome: "SUCCEEDED", evidence }, String(event.occurredAt));
    if (result.outcome === "SUCCEEDED") recovered.push(String(event.barcode));
  }
  return recovered;
}
