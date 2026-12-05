import { createSupabaseAdminClient } from "./supabase/admin.ts";
import { advanceCardQueue, emptyCardQueue, type CardQueue, type CardRequest } from "./shoplingCardQueue.ts";
import { archivedReceiptPopup, receiptOnSaleProof } from "./receiptOnSaleCore";
import { receiptRecord } from "./internalChinaReceiptFollowupCore";
import { SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE } from "./inventoryStockControl";

const rowKey = "shopling:ops-card-dispatch:v1";

export async function requireCorrectionTurn(key:string, ticket:{id?:string;secret?:string}|undefined) {
  const db=await createSupabaseAdminClient();
  if(!db || !ticket?.id || !ticket.secret)throw Error("원장 수정 실행 차례 확인 필요");
  const result=await db.from("commerce_operation_runs").select("result_snapshot").eq("source_event_id",rowKey).maybeSingle();
  const active=(result.data as {result_snapshot?: CardQueue} | null)?.result_snapshot?.active;
  if(result.error || !active?.armed || active.kind!=="receipt" || active.key!==key || active.id!==ticket.id || active.secret!==ticket.secret)
    throw Error("원래 샵플링 실행 대기열에서 이어가세요.");
}

// Only the browser that owns this armed ticket can request its archived popup coordinates.
export async function inspectReceiptTurn(ticket: CardRequest) {
  if (ticket.kind !== "receipt" || !ticket.key.startsWith("receipt-onsale:")) return null;
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("샵플링 대기열 연결 확인 필요");
  const queue = await db.from("commerce_operation_runs").select("result_snapshot").eq("source_event_id", rowKey).maybeSingle();
  if (queue.error) throw new Error("샵플링 대기열 조회 실패");
  const owner = (queue.data as { result_snapshot: CardQueue } | null)?.result_snapshot.active;
  if (!owner?.armed || owner.id !== ticket.id || owner.secret !== ticket.secret || owner.key !== ticket.key || owner.kind !== ticket.kind) return null;
  const events = () => db.from("commerce_operation_runs").select("input_snapshot,correlation_id")
    .eq("operation_type", SHOPLING_STOCK_STATUS_SYNC_OPERATION_TYPE).eq("source", "COMMERCE_OS_INVENTORY_STOCK_CONTROL").eq("status", "SUCCEEDED");
  const terminal = await events().in("source_event_id", [ticket.key + ":SUCCEEDED", ticket.key + ":UNCERTAIN", ticket.key + ":archived-popup"]);
  if (terminal.error) throw new Error("입고 전송 종료 기록 조회 실패");
  const rows = terminal.data as { correlation_id: string; input_snapshot: Record<string, unknown> }[] | null;
  if (!rows?.length || rows.some(row => row.correlation_id !== rows[0].correlation_id)) return null;
  const start = await events().eq("correlation_id", rows[0].correlation_id)
    .eq("input_snapshot->>eventId", ticket.key + ":start").maybeSingle();
  if (start.error) throw new Error("입고 전송 시작 기록 조회 실패");
  const original = receiptRecord((start.data as { input_snapshot: unknown } | null)?.input_snapshot);
  if (original.jobId !== ticket.key || original.desiredStatus !== "ON_SALE" || original.outcome !== "STARTED") return null;
  const expected = receiptRecord(original.evidence).expected;
  const identity = { jobId: ticket.key, barcode: original.barcode };
  const success = rows.find(row => row.input_snapshot.outcome === "SUCCEEDED")?.input_snapshot;
  if (success) {
    const evidence = receiptRecord(success.evidence);
    if (success.jobId !== ticket.key || success.eventId !== ticket.key + ":SUCCEEDED" || success.barcode !== original.barcode ||
        !Array.isArray(expected) || !expected.every(key => typeof key === "string") || !receiptOnSaleProof(evidence, expected, ticket.key)) return null;
    const times = (evidence.stockStateGroupReceipts as unknown[]).map(row =>
      receiptRecord(receiptRecord(receiptRecord(row).evidence).originalSubmitReceipt).invokedAt);
    if (!times.every(time => typeof time === "number" && Number.isSafeInteger(time) && time > 0)) return null;
    return { ...identity, completed: true, invokedAt: Math.min(...times as number[]) };
  }
  const popups = rows.map(row => archivedReceiptPopup(original, row.input_snapshot)).filter(popup => popup !== null);
  const popup = popups[0];
  if (!popup || popups.some(other => popup.tabId !== other.tabId || popup.frameId !== other.frameId || popup.invokedAt !== other.invokedAt)) return null;
  return { ...popup, ...identity };
}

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
