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

// Every active listing in the signed single-B-code plan needs its original
// A21 submit receipt. An ended-only plan or a per-popup success is not a send.
export function receiptOnSaleProof(evidence: unknown, expected: string[], jobId: string) {
  const e = receiptRecord(evidence);
  if (e.stockPlanComplete !== true || !expected.length || !Array.isArray(e.stockStateGroupReceipts)) return false;
  const groups: { lane: string; keys: string[] }[] = [];
  for (const lane of ["OPTION_SEND", "PRODUCT_SALE_STATUS_SEND"]) {
    const keys = expected.filter(entry => entry.startsWith(lane + ":")).map(entry => entry.slice(lane.length + 1));
    for (let i = 0; i < keys.length; i += 200) groups.push({ lane, keys: keys.slice(i, i + 200) });
  }
  let groupIndex = 0, offset = 0;
  let format: "child" | "legacy" | undefined;
  const seen = new Set<string>(), popups = new Set<number>();
  for (const raw of e.stockStateGroupReceipts) {
    const leg = receiptRecord(raw), proof = receiptRecord(receiptRecord(leg.evidence).originalSubmitReceipt);
    const keys = leg.goodsKeys;
    if (!Array.isArray(keys) || !keys.length || proof.goodsKeyQuery !== keys.join(",") ||
      proof.desiredStatus !== "ON_SALE" || !Number.isInteger(proof.popupTabId) || Number(proof.popupTabId) <= 0 ||
      leg.acceptedPopupTabId !== proof.popupTabId || popups.has(Number(proof.popupTabId)) ||
      proof.submitDispatchMethod !== "ORIGINAL_SHOPLING_FUNCTION" || proof.shoplingSubmitInvoked !== true ||
      proof.submitConfirmSeen !== true || proof.submitControlVerified !== true ||
      !Number.isInteger(proof.popupFrameId) || Number(proof.popupFrameId) < 0 ||
      proof.targetChecked !== true || proof.topChecked !== true ||
      proof.productKind !== (leg.transmissionKind === "OPTION_SEND" ? "OPTION" : "SINGLE") ||
      typeof proof.receiptKey !== "string" || proof.receiptKey !== proof.assignmentOwnerKey ||
      !proof.receiptKey.endsWith(":" + proof.productKind + ":" + proof.goodsKeyQuery)) return false;
    const child = jobId + "/a21/" + groupIndex + "/" + offset;
    const group = groups[groupIndex];
    const childFormat = proof.receiptKey.startsWith(jobId + "/a21/");
    if (format && format !== (childFormat ? "child" : "legacy")) return false;
    format = childFormat ? "child" : "legacy";
    if (childFormat) {
      const suffix = ":" + proof.productKind + ":" + proof.goodsKeyQuery;
      const binding = proof.receiptKey.slice(0, -suffix.length);
      const execution = binding.slice(child.length + 1);
      if (!binding.startsWith(child + ":") || (execution !== child && !/^\d{13}-[a-z0-9]+$/.test(execution)) ||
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
