import { createSupabaseAdminClient } from "./supabase/admin.ts";

type ReceiptMode = "PURCHASE_PAYMENT" | "CONFIRMED_PHYSICAL";
export async function claimInboundReceiptMode(
  draftId: string,
  mode: ReceiptMode,
) {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("INBOUND_VOUCHER_STORE");
  const eventId = "inbound-receipt-mode:" + draftId;
  const now = new Date().toISOString();
  const { error } = await db.from("commerce_operation_runs").upsert(
    {
      operation_type: "INTERNAL_CHINA_RECEIPT_MODE",
      status: "SUCCEEDED",
      source: "ops-center-receipt-mode",
      source_event_id: eventId,
      correlation_id: "purchase-run:" + draftId,
      actor_type: "OPS_OPERATOR",
      started_at: now,
      updated_at: now,
      finished_at: now,
      input_snapshot: { draftId },
      result_snapshot: { draftId, mode },
    },
    { onConflict: "source_event_id", ignoreDuplicates: true },
  );
  if (error) throw new Error("INBOUND_VOUCHER_STORE");
  const read = await db
    .from("commerce_operation_runs")
    .select("result_snapshot")
    .eq("source_event_id", eventId)
    .maybeSingle();
  if (
    read.error ||
    (read.data as { result_snapshot?: { mode?: string } })?.result_snapshot
      ?.mode !== mode
  )
    throw new Error("CHINA_RECEIPT_MODE_CONFLICT");
}
