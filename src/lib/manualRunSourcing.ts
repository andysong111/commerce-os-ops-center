import { createHash } from "node:crypto";
import { assertInternalChinaMonthlyPurchaseOpen } from "@/lib/internalChinaMonthlyPurchaseClose";
import { loadChinaOrderLedger } from "@/lib/chinaOrderLedger";
import { loadManualPurchaseRun } from "@/lib/purchaseRunMode";
import { loadVerifiedPurchaseCycleSpend } from "@/lib/purchaseCyclePreflightSpend";
import { confirmSourcingBudgetPlan, loadSourcingBudgetPlan } from "@/lib/sourcingBudgetPlan";
import { sourcingBudgetDecisionFingerprint } from "@/lib/purchaseCyclePreflightDraftCore";
import {
  manualSourceChoices,
  manualSourceLines,
  verifyManualSourcingReservation,
} from "@/lib/manualRunSourcingCore";

export async function manualRunSourcing(draftId: string, value: unknown, expectedDecision: string | null) {
  const choices = manualSourceChoices(value);
  const [run, ledger] = await Promise.all([loadManualPurchaseRun(draftId), loadChinaOrderLedger()]);
  if (!run || ledger.error) throw new Error("MANUAL_SOURCE_DRAFT_UNAVAILABLE");
  const rows = ledger.commitments.filter(
    (r) => r.sourceRunId === draftId && r.sourceSystem === "fast-purchase-mvp",
  );
  if (rows.some((r) => r.orderedQuantity || r.receivedQuantity || r.status !== "RESERVED"))
    throw new Error("MANUAL_SOURCE_DRAFT_CLOSED");
  const targetCycleMonth = run.cycle.cycleStartDate.slice(0, 7);
  await assertInternalChinaMonthlyPurchaseOpen(targetCycleMonth);
  const totalCashKrw =
    run.cashLimitKrw ?? (await loadVerifiedPurchaseCycleSpend(targetCycleMonth)).availableCashKrw;
  const sourcingBudgetKrw = Math.floor((totalCashKrw * run.sourcingBudgetPercent) / 100);
  if (!sourcingBudgetKrw) throw new Error("MANUAL_SOURCE_BUDGET_REQUIRED");
  const input = {
    targetCycleMonth,
    totalCashKrw,
    sourcingBudgetKrw,
    sourcingBudgetPercent: run.sourcingBudgetPercent,
    preferredConceptIds: choices.map((r) => r.conceptId),
    storageSizeByConceptId: Object.fromEntries(choices.map((r) => [r.conceptId, r.storageSize])),
  };
  const plan = await loadSourcingBudgetPlan(input, { requestTimeoutMs: 45_000 });
  if (!plan.supportsTargetDraft) throw new Error("MANUAL_SOURCE_ENGINE_UPDATE_REQUIRED");
  if (
    plan.targetCycleMonth !== targetCycleMonth ||
    plan.totalCashKrw !== totalCashKrw ||
    plan.sourcingBudgetKrw !== sourcingBudgetKrw ||
    plan.sourcingBudgetPercent !== run.sourcingBudgetPercent
  )
    throw new Error("MANUAL_SOURCE_SELECTION_CHANGED");
  const lines = manualSourceLines(plan, choices);
  const fresh = lines.filter((r) => !r.barcode);
  const handoffs = new Map<string, { intakeId: string; outboxId: string }>();
  const pending = new Set<string>();
  for (const reservation of plan.reusedConfirmedVariants) {
    const receipt = reservation.handoff;
    if (!receipt || receipt.draftId !== draftId || !receipt.intakeId || !receipt.outboxId)
      throw new Error("MANUAL_SOURCE_RECEIPT_MISMATCH");
    const line = lines.find((r) => r.conceptId === reservation.conceptId)!;
    handoffs.set(reservation.conceptId, receipt);
    if (receipt.status === "PENDING" && !receipt.externalLineId) {
      pending.add(reservation.conceptId);
      if (rows.some((r) => r.barcode === line.barcode))
        verifyManualSourcingReservation(line, draftId, rows, receipt);
    } else {
      if (receipt.status !== "SENT" || receipt.externalLineId !== draftId + ":" + reservation.barcode)
        throw new Error("MANUAL_SOURCE_RECEIPT_MISMATCH");
      verifyManualSourcingReservation(line, draftId, rows, receipt);
    }
  }
  if ((fresh.length || pending.size) && !plan.readyForConfirmation)
    throw new Error("MANUAL_SOURCE_PLAN_BLOCKED");
  const decision =
    "sha256:" +
    createHash("sha256")
      .update(
        JSON.stringify({
          draftId,
          source: plan.sourceFingerprint,
          plan: sourcingBudgetDecisionFingerprint(plan),
          lines,
        }),
      )
      .digest("hex");
  if (!expectedDecision) return { lines, decision, committed: false };
  if (expectedDecision !== decision) throw new Error("MANUAL_SOURCE_SELECTION_CHANGED");
  if (fresh.length || pending.size) {
    const result = await confirmSourcingBudgetPlan({
      ...input,
      targetDraftId: draftId,
      expectedSourceFingerprint: plan.sourceFingerprint,
      expectedPlanFingerprint: plan.planFingerprint,
    });
    if (
      !result.ok ||
      result.status !== "COMPLETE" ||
      result.failure ||
      result.selectedCount !== fresh.length ||
      result.confirmedCount !== fresh.length ||
      result.results.length !== fresh.length
    )
      throw new Error("MANUAL_SOURCE_CONFIRM_INCOMPLETE");
    const receipts = new Map(result.results.map((r) => [r.conceptId, r]));
    if (receipts.size !== fresh.length) throw new Error("MANUAL_SOURCE_RECEIPT_MISMATCH");
    for (const line of fresh) {
      const receipt = receipts.get(line.conceptId);
      if (
        receipt?.purchaseDraftId !== draftId ||
        receipt.status !== "SOURCING_CONFIRMED" ||
        receipt.purchaseOutboxStatus !== "SENT" ||
        typeof receipt.intakeId !== "string" ||
        !receipt.intakeId ||
        typeof receipt.outboxId !== "string" ||
        !receipt.outboxId ||
        receipt.quantity !== line.quantity ||
        typeof receipt.assignedCode !== "string" ||
        receipt.externalLineId !== draftId + ":" + receipt.assignedCode
      )
        throw new Error("MANUAL_SOURCE_RECEIPT_MISMATCH");
      handoffs.set(line.conceptId, { intakeId: receipt.intakeId, outboxId: receipt.outboxId });
      line.barcode = receipt.assignedCode;
    }
  }
  if (pending.size) {
    const updated = await loadSourcingBudgetPlan(input, { requestTimeoutMs: 45_000 });
    for (const conceptId of pending) {
      const reservation = updated.reusedConfirmedVariants.find((row) => row.conceptId === conceptId);
      const receipt = reservation?.handoff;
      const original = handoffs.get(conceptId)!;
      if (
        !receipt ||
        receipt.status !== "SENT" ||
        receipt.draftId !== draftId ||
        receipt.intakeId !== original.intakeId ||
        receipt.outboxId !== original.outboxId ||
        receipt.externalLineId !== draftId + ":" + reservation!.barcode
      ) {
        throw new Error("MANUAL_SOURCE_RECEIPT_MISMATCH");
      }
    }
  }
  const saved = await loadChinaOrderLedger();
  if (saved.error || new Set(lines.map((r) => r.barcode)).size !== lines.length)
    throw new Error("MANUAL_SOURCE_RECEIPT_MISMATCH");
  for (const line of lines)
    verifyManualSourcingReservation(line, draftId, saved.commitments, handoffs.get(line.conceptId));
  return { lines, decision, committed: true };
}
