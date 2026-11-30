import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { buildConfirmedInboundVoucher } from "@/lib/confirmedInboundVoucher";
import { loadInternalChinaOndolpassReceiptContext } from "@/lib/internalChinaOndolpassReceiptObservation";
import { physicalReceiptFromObservation } from "@/lib/ondolpassPhysicalReceipt";
import { physicalReceiptRecorded } from "@/lib/ondolpassPhysicalReceiptStore";
import { loadForwarderInvoice } from "@/lib/internalChinaForwarderInvoice";
import { loadStoredInternalChinaPurchaseDraftForCost } from "@/lib/internalChinaPurchaseDraft";
import { readPurchasePlanningFx, type PurchasePlanningFx } from "@/lib/purchasePlanningFx";
import {
  receiptRecord,
  validInternalReceiptId,
} from "@/lib/internalChinaReceiptFollowupCore";

const stageId = (draftId: string) => "inbound-voucher-stage:" + draftId;
export const postedId = (draftId: string) =>
  "inbound-voucher-posted:" + draftId;
export async function inboundStore() {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("INBOUND_VOUCHER_STORE");
  return db;
}
export async function readInboundRecord(id: string) {
  const { data, error } = await (
    await inboundStore()
  )
    .from("commerce_operation_runs")
    .select("result_snapshot")
    .eq("source_event_id", id)
    .maybeSingle();
  if (error) throw new Error("INBOUND_VOUCHER_STORE");
  return data ? receiptRecord(receiptRecord(data).result_snapshot) : null;
}
export async function inboundSourceContext(draftId: string) {
  const context = await loadInternalChinaOndolpassReceiptContext(draftId);
  const physical =
    context.observation && physicalReceiptFromObservation(context.observation);
  if (
    !physical ||
    physical.evidenceHash !== context.evidenceHash ||
    physical.cycleMonth !== context.cycleMonth ||
    !(await physicalReceiptRecorded(physical))
  )
    throw new Error("INBOUND_VOUCHER_PHYSICAL");
  const invoice = await loadForwarderInvoice(context);
  if (!invoice) throw new Error("INBOUND_VOUCHER_INVOICE");
  return { physical, invoice, evidence: context.evidence };
}
async function evaluate(draftId: string, schedule: unknown, fx: PurchasePlanningFx | "legacy-v1") {
  const { physical, invoice, evidence } = await inboundSourceContext(draftId);
  return {
    voucher: buildConfirmedInboundVoucher(
      schedule,
      physical,
      invoice,
      fx,
    ),
    evidence,
  };
}
export async function loadInboundProposal(draftId: string) {
  const saved = await readInboundRecord(stageId(draftId));
  if (!saved) return null;
  const quote = readPurchasePlanningFx(saved.planningFx);
  if (!quote && (saved.planningFx !== undefined || saved.state !== "POSTING"))
    throw new Error("INBOUND_VOUCHER_SAVED_FX");
  const plan = await evaluate(draftId, saved.schedule, quote ?? "legacy-v1");
  if (
    saved.hash !== plan.voucher.hash ||
    !validInternalReceiptId(saved.receiptId)
  )
    throw new Error("INBOUND_VOUCHER_CHANGED");
  return { ...plan, receiptId: saved.receiptId };
}
export async function verifyPostedInbound(draftId: string, hash: string, fingerprint: string) {
  const id = postedId(draftId);
  const posted = await readInboundRecord(id);
  if (posted?.hash !== hash || !/^sha256:[a-f0-9]{64}$/.test(fingerprint)) throw new Error("INBOUND_VOUCHER_READBACK");
  if (posted.fingerprint === fingerprint) return;
  const result = await (await inboundStore()).from("commerce_operation_runs")
    .update({result_snapshot:{...posted,fingerprint},updated_at:new Date().toISOString()}).eq("source_event_id",id)
    .eq("result_snapshot->>hash",hash);
  if (result.error || (await readInboundRecord(id))?.fingerprint !== fingerprint) throw new Error("INBOUND_VOUCHER_READBACK");
}
export async function lockInboundProposal(draftId: string, hash: string) {
  const previous = await readInboundRecord(stageId(draftId));
  if (previous?.hash !== hash) throw new Error("INBOUND_VOUCHER_CHANGED");
  if (previous.state !== "POSTING") {
    const result = await (
      await inboundStore()
    )
      .from("commerce_operation_runs")
      .update({
        result_snapshot: { ...previous, state: "POSTING" },
        updated_at: new Date().toISOString(),
      })
      .eq("source_event_id", stageId(draftId))
      .eq("result_snapshot->>hash", hash)
      .eq("result_snapshot->>state", "STAGED");
    if (result.error) throw new Error("INBOUND_VOUCHER_STORE");
  }
  const saved = await readInboundRecord(stageId(draftId));
  if (saved?.hash !== hash || saved.state !== "POSTING")
    throw new Error("INBOUND_VOUCHER_CHANGED");
}
export async function stageInboundProposal(
  draftId: string,
  schedule: unknown,
  previewOnly: boolean,
) {
  const draft = await loadStoredInternalChinaPurchaseDraftForCost(draftId);
  const quote = readPurchasePlanningFx(draft?.planningFx);
  if (!quote) throw new Error("INBOUND_VOUCHER_SAVED_FX");
  const { voucher } = await evaluate(draftId, schedule, quote);
  if (draft?.cycleMonth !== voucher.cycleMonth) throw new Error("INBOUND_VOUCHER_SCOPE");
  if (!previewOnly) {
    const previous = await readInboundRecord(stageId(draftId));
    if (!previous || previous.hash !== voucher.hash) {
      if (
        previous?.state === "POSTING" ||
        (await readInboundRecord(postedId(draftId)))
      )
        throw new Error("INBOUND_VOUCHER_CHANGED");
      const now = new Date().toISOString();
      const table = (await inboundStore()).from("commerce_operation_runs");
      const snapshot = {
        hash: voucher.hash,
        receiptId: randomUUID(),
        state: "STAGED",
        planningFx: quote,
        schedule: {
          draftId,
          scopeHash: voucher.scopeHash,
          currency: "CNY",
          amountUnit: "fen",
          forwarderInvoiceKrw: voucher.invoiceKrw,
          orders: voucher.orders,
          lines: voucher.lines,
          excluded: receiptRecord(schedule).excluded,
        },
      };
      const result = previous
        ? await table
            .update({ result_snapshot: snapshot, updated_at: now })
            .eq("source_event_id", stageId(draftId))
            .eq("result_snapshot->>hash", String(previous.hash))
            .eq("result_snapshot->>state", "STAGED")
        : await table.upsert(
            {
              source_event_id: stageId(draftId),
              operation_type: "INTERNAL_CHINA_INBOUND_VOUCHER_STAGE",
              status: "SUCCEEDED",
              source: "ops-center-inbound-voucher",
              correlation_id: "purchase-run:" + draftId,
              actor_type: "OPS_OPERATOR",
              started_at: now,
              updated_at: now,
              finished_at: now,
              input_snapshot: { draftId },
              result_snapshot: snapshot,
            },
            { onConflict: "source_event_id", ignoreDuplicates: true },
          );
      if (result.error) throw new Error("INBOUND_VOUCHER_STORE");
    }
    if ((await loadInboundProposal(draftId))?.voucher.hash !== voucher.hash)
      throw new Error("INBOUND_VOUCHER_CHANGED");
  }
  return {
    hash: voucher.hash,
    quantity: voucher.quantity,
    items: voucher.items.length,
    orders: voucher.orders.length,
    invoiceKrw: voucher.invoiceKrw,
  };
}
