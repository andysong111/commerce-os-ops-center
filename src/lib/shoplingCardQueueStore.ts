import { createSupabaseAdminClient } from "./supabase/admin.ts";
import { advanceCardQueue, emptyCardQueue, type CardQueue, type CardRequest } from "./shoplingCardQueue.ts";

const rowKey = "shopling:ops-card-dispatch:v1";

// source_event_id is unique. PostgREST applies the revision predicate and the change in one UPDATE.
export async function updateCardQueue(req: CardRequest) {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("샵플링 대기열 저장소 연결 필요");
  for (let attempt = 0; attempt < 12; attempt++) {
    const read = await db.from("commerce_operation_runs").select("result_snapshot").eq("source_event_id", rowKey).maybeSingle();
    if (read.error) throw new Error("샵플링 대기열 조회 실패");
    const previous = (read.data as { result_snapshot: CardQueue } | null)?.result_snapshot;
    const current = previous ?? emptyCardQueue();
    // A worker can finish after its Ops page closes. Reconcile the market orchestration from its own ledger.
    const holder = current.active;
    let base = current;
    if (holder?.kind === "market" && holder.id !== req.id && req.action === "take") {
      const original = await db.from("shopling_market_auto_orchestrations").select("state")
        .eq("id", holder.id.slice("market:".length)).maybeSingle();
      if (!original.error && ["completed", "completed_with_exceptions", "exception", "cancelled"].includes(String((original.data as { state?: string } | null)?.state))) {
        base = advanceCardQueue(current, { ...holder, action: "leave" }, Date.now()).queue;
      }
    }
    const { queue, reply } = advanceCardQueue(base, req, Date.now());
    if (queue === current) return reply;
    const write = previous
      ? await db.from("commerce_operation_runs").update({ result_snapshot: queue }).eq("source_event_id", rowKey)
        .eq("result_snapshot->>revision", String(current.revision)).select("id")
      : await db.from("commerce_operation_runs").upsert({ operation_type: "SHOPLING_CARD_DISPATCH_QUEUE", status: "RUNNING",
        source: "ops-center", source_event_id: rowKey, correlation_id: rowKey, result_snapshot: queue },
        { onConflict: "source_event_id", ignoreDuplicates: true }).select("id");
    if (write.error) throw new Error("샵플링 대기열 저장 실패");
    if (Array.isArray(write.data) && write.data.length === 1) return reply;
  }
  throw new Error("대기열 변경 중");
}
