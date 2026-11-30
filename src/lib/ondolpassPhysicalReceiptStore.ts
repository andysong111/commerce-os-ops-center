import { isDeepStrictEqual } from "node:util";
import { createSupabaseAdminClient } from "./supabase/admin.ts";
import { physicalReceiptFromObservation } from "./ondolpassPhysicalReceipt.ts";

type Receipt = NonNullable<ReturnType<typeof physicalReceiptFromObservation>>;
const operation = "INTERNAL_CHINA_PHYSICAL_RECEIPT";
function eventId(receipt: Receipt) {
  return ["physical-receipt", receipt.draftId, receipt.evidenceHash, receipt.snapshotHash].join(":");
}
export async function physicalReceiptRecorded(receipt: Receipt) {
  const store = await createSupabaseAdminClient();
  if (!store) throw new Error("PHYSICAL_RECEIPT_STORE");
  const { data, error } = await store.from("commerce_operation_runs").select("result_snapshot")
    .eq("source_event_id", eventId(receipt)).eq("operation_type", operation).maybeSingle();
  if (error) throw new Error("PHYSICAL_RECEIPT_STORE");
  if (!data) return false;
  if (!isDeepStrictEqual((data as { result_snapshot?: unknown }).result_snapshot, receipt)) throw new Error("PHYSICAL_RECEIPT_CONFLICT");
  return true;
}
export async function confirmPhysicalReceipt(receipt: Receipt) {
  const store = await createSupabaseAdminClient();
  if (!store) throw new Error("PHYSICAL_RECEIPT_STORE");
  const now = new Date().toISOString();
  const { error } = await store.from("commerce_operation_runs").upsert({
    operation_type: operation, source: "ops-center-ondolpass-physical-receipt", status: "SUCCEEDED",
    source_event_id: eventId(receipt), correlation_id: "purchase-run:" + receipt.draftId, actor_type: "OPS_OPERATOR",
    started_at: now, finished_at: now, updated_at: now, input_snapshot: { snapshotHash: receipt.snapshotHash }, result_snapshot: receipt,
  }, { onConflict: "source_event_id", ignoreDuplicates: true });
  if (error || !(await physicalReceiptRecorded(receipt))) throw new Error("PHYSICAL_RECEIPT_STORE");
}
