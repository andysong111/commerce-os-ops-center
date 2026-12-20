import type { InventoryStockControlReport } from "./inventoryStockControl";
import type { InventoryStockEstimateBaselineEvent } from "./inventoryStockEstimateBaselines";
import { receiptFollowupBundle, receiptRecord, type ReceiptStoredRow } from "./internalChinaReceiptFollowupCore";

export type ReceiptOnSaleRow = {
  barcode: string; receiptId: string; quantity: number; jobId: string;
  state: "PENDING" | "STARTED" | "ACCEPTED" | "HELD"; message: string; canStart: boolean; canHold?: boolean;
  canRecheck?: boolean;
  expectedGoodsKeys?: string[];
  stockBasis?: "EXACT" | "PHYSICAL_RECEIPT";
};
type ReceiptTarget = Pick<ReceiptOnSaleRow, "barcode" | "receiptId" | "quantity" | "jobId"> & { receivedAt: number; verifiedPhysical: boolean };

export function receiptOnSaleTargets(draftId: string, rows: ReceiptStoredRow[]) {
  const batches = new Map<string, ReceiptStoredRow[]>();
  for (const row of rows) {
    const r = receiptRecord(row.result_snapshot);
    if (r.actualOrderEvidenceReconciled === true && !r.receiptId) continue;
    const input = receiptRecord(row.input_snapshot);
    if (r.draftId !== draftId || input.sourceRunId !== draftId || receiptRecord(input.payload).draftId !== draftId || r.accepted !== true) throw new Error("입고 원장의 차시와 승인 상태를 확인하세요.");
    const id = String(r.receiptId ?? "");
    const batch = batches.get(id) ?? [];
    batch.push(row); batches.set(id, batch);
  }
  const targets = new Map<string, ReceiptTarget>();
  for (const [receiptId, rows] of batches) {
    const bundle = receiptFollowupBundle(receiptId, rows);
    const verified = new Set(rows.flatMap(row => {
      const result = receiptRecord(row.result_snapshot);
      const payload = receiptRecord(receiptRecord(row.input_snapshot).payload);
      return /^[a-f0-9]{64}$/.test(String(result.pricingVoucherHash)) && payload.pricingVoucherHash === result.pricingVoucherHash &&
        /^sha256:[a-f0-9]{64}$/.test(String(payload.confirmedPhysicalHash)) ? [String(result.barcode)] : [];
    }));
    for (const line of bundle.lines) {
      const old = targets.get(line.barcode);
      const receivedAt = Date.parse(line.receivedAt);
      const latest = !old || receivedAt > old.receivedAt || (receivedAt === old.receivedAt && receiptId > old.receiptId);
      const id = latest ? receiptId : old.receiptId;
      targets.set(line.barcode, { barcode: line.barcode, receiptId: id, receivedAt: Math.max(old?.receivedAt ?? 0, receivedAt),
        verifiedPhysical: latest ? verified.has(line.barcode) : old.verifiedPhysical,
        quantity: (old?.quantity ?? 0) + line.quantity, jobId: `receipt-onsale:${id}:${line.barcode}` });
    }
  }
  return [...targets.values()].sort((a, b) => a.barcode.localeCompare(b.barcode));
}

export function receiptOnSaleState(target: ReceiptTarget, report: InventoryStockControlReport | undefined,
  events: Record<string, unknown>[], estimate?: InventoryStockEstimateBaselineEvent): ReceiptOnSaleRow {
  const matching = events.filter(e => e.jobId === target.jobId).sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)));
  const end = matching.find(e => e.outcome === "SUCCEEDED") ?? matching.find(e => ["FAILED", "UNCERTAIN"].includes(String(e.outcome)));
  const start = matching.find(e => e.outcome === "STARTED");
  const held = (message: string, canStart = false): ReceiptOnSaleRow => ({ ...target, state: "HELD", message, canStart });
  if (end && start) {
    if (end.outcome === "SUCCEEDED" && receiptRecord(end.evidence).stockPlanComplete === true) {
      const failures = Number(receiptRecord(end.evidence).marketFailureCount);
      const expected = receiptRecord(start.evidence).expected;
      const expectedGoodsKeys = Array.isArray(expected) ? [...new Set(expected
        .map(entry => /^(?:OPTION_SEND|PRODUCT_SALE_STATUS_SEND):([0-9]+)$/.exec(String(entry))?.[1])
        .filter((key): key is string => Boolean(key)))] : [];
      return { ...target, state: "ACCEPTED", expectedGoodsKeys, message: failures > 0 ?
        `Shopling 접수 완료 · 마켓 실패 표시 ${failures}건` : "Shopling 전송 접수 확인", canStart: false };
    }
    if (archivedReceiptPopup(start, end)) {
      return held(receiptRecord(end.evidence).failureCode === "A21_POPUP_NOT_OPENED_HF53"
        ? "옵션 전송 접수 완료 · 상품 판매중 전송창이 열리지 않아 보류"
        : "원본 송신 기록 확인 · 남은 판매중 전송 확인 필요");
    }
    return held(String(end.message || "전송 결과 확인 필요"));
  }
  if (start) return { ...target, state: "STARTED", canHold: Date.now() - Date.parse(String(start.occurredAt)) >= 31 * 60_000, message: "시작 기록 있음 · 원래 전송의 접수 결과 확인 대기", canStart: false };
  const older = events.filter(e => e.barcode === target.barcode && e.jobId !== target.jobId);
  const unresolved = older.find(e => e.outcome === "STARTED" && !older.some(other => other.jobId === e.jobId &&
    (other.outcome === "SUCCEEDED" || (other.outcome === "FAILED" && target.verifiedPhysical &&
      Number(receiptRecord(other.evidence).marketFailureCount) > 0 && Date.parse(String(other.occurredAt)) < target.receivedAt))));
  if (unresolved) {
    const stopped = older.some(e => e.jobId === unresolved.jobId && ["FAILED","UNCERTAIN"].includes(String(e.outcome)));
    return { ...target, jobId: String(unresolved.jobId), state: stopped ? "HELD" : "STARTED", canStart: false, canHold: !stopped && Date.now() - Date.parse(String(unresolved.occurredAt)) >= 31 * 60_000,
      message: "이 B코드의 이전 입고 전송 결과 확인 필요" };
  }
  const row = report?.rows.find(r => r.barcode === target.barcode);
  if (report?.state !== "READY") return held("현재 재고 원장을 읽은 뒤 다시 확인해 주세요.");
  const exact = Boolean(row?.salesCoverageReady && row.inventoryQuantityKnown !== false && !row.manualStatusOnly);
  const sinceReceipt = (value: string | null) => Date.parse(value ?? "") >= target.receivedAt;
  const estimateOut = estimate?.stockBand === "OUT" || estimate?.estimatedQuantity === 0;
  if (estimate && estimateOut && sinceReceipt(estimate.occurredAt) &&
      !(exact && row && Date.parse(row.resetAt) > Date.parse(estimate.occurredAt))) return held("입고 후 기록한 품절 상태입니다.");
  if (!exact && !target.verifiedPhysical) return held("온돌패스 실입고 또는 현재 재고 확인 필요");
  const coverageOnly = !row?.salesCoverageReady && row?.syncBlockReason?.endsWith("판매 범위를 완전히 확인하지 못했습니다.");
  const latestSyncAt = Date.parse(row?.latestSyncAt ?? "");
  const olderUncertain = row?.syncBlocked === false && latestSyncAt < target.receivedAt && Date.now() - latestSyncAt > 35 * 60_000;
  if (row && ((row.syncBlocked && !coverageOnly) || row.latestSyncOutcome === "STARTED" ||
      (row.latestSyncOutcome === "UNCERTAIN" && !olderUncertain))) return held(row.syncBlockReason || "이전 전송 결과 확인 필요");
  if (row && ((exact && (row.desiredStatus !== "ON_SALE" || !Number.isSafeInteger(row.exactInventoryQuantity) || row.exactInventoryQuantity <= 0)) ||
      (row.desiredStatus === "SOLD_OUT" && (sinceReceipt(row.resetAt) || sinceReceipt(row.desiredSince))))) return held("현재 판매 가능 재고 없음");
  const check = matching.filter(e => e.outcome === "PREFLIGHT_HELD" || e.outcome === "PREFLIGHT_READY").at(-1);
  const stockBasis = exact ? "EXACT" : "PHYSICAL_RECEIPT";
  if (check?.outcome === "PREFLIGHT_HELD") return { ...held(String(check.message)), canRecheck: true, stockBasis };
  return { ...target, stockBasis, state: "PENDING", canStart: true, message: !exact ? "실입고 확인 · 수량 변경 없이 판매중 전송 대기" :
    row?.syncNeeded ? "판매중 전송 대기" : "판매중 덮어쓰기 전송 대기" };
}

function receiptGroups(expected: string[]) {
  const groups: { lane: string; keys: string[] }[] = [];
  for (const lane of ["OPTION_SEND", "PRODUCT_SALE_STATUS_SEND"]) {
    const keys = expected.filter(entry => entry.startsWith(lane + ":")).map(entry => entry.slice(lane.length + 1));
    for (let i = 0; i < keys.length; i += 200) groups.push({ lane, keys: keys.slice(i, i + 200) });
  }
  return groups;
}

export function originalStockSubmit(proof: Record<string, unknown>, kind: string, query: string, desired: "ON_SALE" | "SOLD_OUT" = "ON_SALE") {
  return proof.productKind === kind && proof.goodsKeyQuery === query && proof.desiredStatus === desired &&
    Number.isSafeInteger(proof.popupTabId) && Number(proof.popupTabId) > 0 &&
    Number.isSafeInteger(proof.popupFrameId) && Number(proof.popupFrameId) >= 0 &&
    proof.submitDispatchMethod === "ORIGINAL_SHOPLING_FUNCTION" && proof.shoplingSubmitInvoked === true &&
    proof.submitConfirmSeen === true && proof.submitControlVerified === true && proof.targetChecked === true && proof.topChecked === true &&
    typeof proof.receiptKey === "string" && proof.receiptKey === proof.assignmentOwnerKey && proof.receiptKey.endsWith(":" + kind + ":" + query);
}

export function boundToStockChild(key: string, kind: string, query: string, child: string) {
  const binding = key.slice(0, -(":" + kind + ":" + query).length);
  const execution = binding.slice(child.length + 1);
  return binding.startsWith(child + ":") && (execution === child || /^\d{13}-[a-z0-9]+$/.test(execution));
}

// An options batch can finish before the following product-status popup fails to open.
// Return the last verified options popup for a read-only browser check. The product stays held.
function settledOptionsBeforeMissingPopup(e: Record<string, unknown>, expected: string[], jobId: string) {
  if (e.stage !== "A21_LIST" || e.priorA21TransmissionSubmitted !== false || e.retryAllowedAutomatically !== true ||
      e.originalSubmitReceipt || e.lastMileReceipt ||
      [e.popupTabIds, e.newResultTabIds].some(ids => ids !== undefined && (!Array.isArray(ids) || ids.length > 0)) ||
      e.goodsKeyIndex !== 0 || !Array.isArray(e.history) || !Array.isArray(e.completedStockPlanLegs)) return null;
  if (expected.some(key => !/^(?:OPTION_SEND|PRODUCT_SALE_STATUS_SEND):[0-9]+$/.test(key)) ||
      new Set(expected).size !== expected.length) return null;
  const groups = receiptGroups(expected);
  const index = Number(e.stoppedGroup);
  const remaining = groups.slice(index);
  if (!index || !remaining.length || groups.slice(0, index).some(g => g.lane !== "OPTION_SEND") ||
      remaining.some(g => g.lane !== "PRODUCT_SALE_STATUS_SEND") || !Array.isArray(e.remainingTransmissionGroups) ||
      remaining.length !== e.remainingTransmissionGroups.length) return null;
  for (const [i, group] of remaining.entries()) {
    const declared = receiptRecord(e.remainingTransmissionGroups[i]);
    const keys = declared.goodsKeys;
    if (declared.transmissionKind !== group.lane || declared.desiredStatus !== "ON_SALE" ||
        !Array.isArray(keys) || keys.length !== group.keys.length ||
        !group.keys.every((key, pos) => keys[pos] === key)) return null;
  }
  const child = jobId + "/a21/" + index + "/0";
  const query = remaining[0].keys.join(",");
  const history = e.history.map(receiptRecord);
  const prepared = history.findIndex(entry => entry.preparedAck === true && entry.transmissionKind === remaining[0].lane &&
    typeof entry.preparedOwnerKey === "string" && boundToStockChild(entry.preparedOwnerKey, "SINGLE", query, child) &&
    entry.preparedOwnerKey.endsWith(":SINGLE:" + query) && entry.preparedGoodsKeyQuery === query);
  if (prepared < 0 || !history.slice(prepared).some(entry => entry.canonicalStage === "POPUP_OPENING") ||
      history.slice(prepared).some(entry => entry.stage === "WAIT_A21_RESULT" || entry.completedGroup || entry.shoplingSubmitInvoked ||
        entry.lastMileReceipt || entry.originalSubmitReceipt || entry.resultTabId || entry.popupTabId)) return null;

  const optionPlan = expected.filter(key => key.startsWith("OPTION_SEND:"));
  const legs = e.completedStockPlanLegs.map(receiptRecord);
  if (!verifiedStockLegs(legs, optionPlan, jobId)) return null;
  for (const leg of legs) {
    const detail = receiptRecord(leg.evidence);
    const proof = receiptRecord(detail.originalSubmitReceipt);
    if (!String(proof.receiptKey).startsWith(jobId + "/a21/") || leg.transmissionKind !== "OPTION_SEND" ||
        detail.terminal !== true || detail.rowsBalanced !== true || detail.processingOverlayPresent !== false ||
        !Number.isSafeInteger(detail.totalCount) || !Number.isSafeInteger(detail.successCount) || !Number.isSafeInteger(detail.failureCount) ||
        Number(detail.successCount) < 0 || Number(detail.failureCount) < 0 || Number(detail.totalCount) <= 0 ||
        Number(detail.totalCount) !== Number(detail.successCount) + Number(detail.failureCount) ||
        detail.totalCount !== proof.payloadCount || !Number.isSafeInteger(proof.invokedAt) || Number(proof.invokedAt) <= 0) return null;
  }
  const last = receiptRecord(receiptRecord(legs.at(-1)?.evidence).originalSubmitReceipt);
  return { tabId: Number(last.popupTabId), frameId: Number(last.popupFrameId), invokedAt: Number(last.invokedAt) };
}

// The B-code stays held. This identifies the exact archived popup to inspect
// before giving an unrelated job the browser. It does not authorize a replay.
export function archivedReceiptPopup(startValue: unknown, terminalValue: unknown) {
  const start = receiptRecord(startValue), end = receiptRecord(terminalValue);
  if (typeof start.jobId !== "string" || !start.jobId.startsWith("receipt-onsale:") || start.jobId !== end.jobId ||
      start.outcome !== "STARTED" || end.outcome !== "UNCERTAIN" || end.eventId !== start.jobId + ":UNCERTAIN" ||
      start.barcode !== end.barcode || end.desiredStatus !== "ON_SALE" || start.desiredStatus !== "ON_SALE") return null;
  const e = receiptRecord(end.evidence), expected = receiptRecord(start.evidence).expected;
  if (e.code !== "SHOPLING_HF102_PARTIAL_OR_UNCERTAIN" || !["HF86_TRUSTED_CLICK_POPUP_TIMEOUT", "A21_POPUP_NOT_OPENED_HF53"].includes(String(e.failureCode)) ||
      e.retrySafe !== false || e.stockPlanComplete !== false || e.browserMutationStarted !== true ||
      e.continueRemainingBcodesAfterFailure !== true || !Array.isArray(e.coalescedJobIds) ||
      e.coalescedJobIds.length !== 1 || e.coalescedJobIds[0] !== start.jobId || e.coalescedTransmission !== false ||
      !Number.isSafeInteger(e.stoppedGroup) || Number(e.stoppedGroup) < 0 || !Number.isSafeInteger(e.goodsKeyIndex) ||
      Number(e.goodsKeyIndex) < 0 || !Array.isArray(expected) || !expected.every(key => typeof key === "string") || !Array.isArray(e.history)) return null;
  const child = start.jobId + "/a21/" + e.stoppedGroup + "/" + e.goodsKeyIndex;
  const group = receiptGroups(expected)[Number(e.stoppedGroup)];
  if (!group || e.sharedA21OwnerJobId !== child) return null;
  if (e.failureCode === "A21_POPUP_NOT_OPENED_HF53") return settledOptionsBeforeMissingPopup(e, expected, start.jobId);
  const kind = group.lane === "OPTION_SEND" ? "OPTION" : "SINGLE";
  let popup: { tabId: number; frameId: number; invokedAt: number } | null = null;
  for (const row of e.history) {
    const r = receiptRecord(receiptRecord(row).lastMileReceipt);
    if (!r.shoplingSubmitInvoked || typeof r.receiptKey !== "string" || !r.receiptKey.startsWith(child + ":")) continue;
    const keys = typeof r.goodsKeyQuery === "string" ? r.goodsKeyQuery.split(",") : [];
    const query = group.keys.slice(Number(e.goodsKeyIndex), Number(e.goodsKeyIndex) + keys.length).join(",");
    if (!query || !originalStockSubmit(r, kind, query) || !boundToStockChild(r.receiptKey, kind, query, child) ||
        !Number.isSafeInteger(r.invokedAt) || Number(r.invokedAt) <= 0) return null;
    if (popup && (popup.tabId !== r.popupTabId || popup.frameId !== r.popupFrameId || popup.invokedAt !== r.invokedAt)) return null;
    popup = { tabId: Number(r.popupTabId), frameId: Number(r.popupFrameId), invokedAt: Number(r.invokedAt) };
  }
  return popup;
}

// Every listing in the signed single-B-code plan needs its original A21 submit receipt.
export function receiptOnSaleProof(evidence: unknown, expected: string[], jobId: string) {
  const e = receiptRecord(evidence);
  return e.stockPlanComplete === true && Array.isArray(e.stockStateGroupReceipts) &&
    verifiedStockLegs(e.stockStateGroupReceipts, expected, jobId);
}

function verifiedStockLegs(legs: unknown[], expected: string[], jobId: string) {
  if (!expected.length || !legs.length) return false;
  const groups = receiptGroups(expected);
  let groupIndex = 0, offset = 0;
  let format: "child" | "legacy" | undefined;
  const seen = new Set<string>(), popups = new Set<number>();
  for (const raw of legs) {
    const leg = receiptRecord(raw), proof = receiptRecord(receiptRecord(leg.evidence).originalSubmitReceipt);
    const keys = leg.goodsKeys;
    const kind = leg.transmissionKind === "OPTION_SEND" ? "OPTION" : "SINGLE";
    if (!Array.isArray(keys) || !keys.length || typeof proof.receiptKey !== "string" ||
        !originalStockSubmit(proof, kind, keys.join(",")) || leg.acceptedPopupTabId !== proof.popupTabId || popups.has(Number(proof.popupTabId))) return false;
    const child = jobId + "/a21/" + groupIndex + "/" + offset;
    const group = groups[groupIndex];
    const childFormat = proof.receiptKey.startsWith(jobId + "/a21/");
    if (format && format !== (childFormat ? "child" : "legacy")) return false;
    format = childFormat ? "child" : "legacy";
    if (childFormat) {
      if (!boundToStockChild(proof.receiptKey, kind, keys.join(","), child) ||
          !group || group.lane !== leg.transmissionKind || group.keys.slice(offset, offset + keys.length).join(",") !== proof.goodsKeyQuery) return false;
      offset += keys.length;
      if (offset === group.keys.length) { groupIndex++; offset = 0; }
    } else if (!proof.receiptKey.startsWith(jobId + ":")) return false;
    popups.add(Number(proof.popupTabId));
    for (const key of keys) {
      const entry = leg.transmissionKind + ":" + key;
      if (seen.has(entry)) return false;
      seen.add(entry);
    }
  }
  return seen.size === expected.length && expected.every(key => seen.has(key));
}
