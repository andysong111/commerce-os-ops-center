import { isDeepStrictEqual } from "node:util";
import { createSupabaseAdminClient } from "./supabase/admin.ts";
import { checkedOrderReview, type OrderReview } from "./purchaseOrderReview.ts";

type Scope = { draftId: string; evidenceHash: string; lines: { orderNo?: string | null }[] };
const eventId = (scope: Scope) => ["1688-order-review", scope.draftId, scope.evidenceHash].join(":");

export async function readOrderReview(scope: Scope) {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("ORDER_REVIEW_STORE");
  const { data, error } = await db.from("commerce_operation_runs").select("result_snapshot")
    .eq("source_event_id", eventId(scope)).maybeSingle();
  if (error) throw new Error("ORDER_REVIEW_STORE");
  return data ? checkedOrderReview((data as { result_snapshot?: unknown }).result_snapshot, scope.lines.map(r => r.orderNo)) : null;
}

export async function recordOrderReview(scope: Scope, value: unknown, previousHash: unknown): Promise<OrderReview> {
  const next = checkedOrderReview(value, scope.lines.map(r => r.orderNo));
  const prior = await readOrderReview(scope);
  if (isDeepStrictEqual(prior, next)) return next;
  if ((prior?.sourceHash ?? null) !== previousHash || prior?.sourceHash === next.sourceHash) throw new Error("ORDER_REVIEW_CONFLICT");
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("ORDER_REVIEW_STORE");
  const now = new Date().toISOString();
  const fields = { result_snapshot: next, updated_at: now, finished_at: now };
  const write = prior
    ? await db.from("commerce_operation_runs").update(fields).eq("source_event_id", eventId(scope))
        .eq("result_snapshot->>sourceHash", prior.sourceHash)
    : await db.from("commerce_operation_runs").upsert({ ...fields, source_event_id: eventId(scope),
        operation_type: "INTERNAL_CHINA_ORDER_CASH_REVIEW", status: "SUCCEEDED", started_at: now,
        actor_type: "OPS_OPERATOR", source: "ops-center-order-review", correlation_id: "purchase-run:" + scope.draftId,
        input_snapshot: { draftId: scope.draftId, evidenceHash: scope.evidenceHash },
      }, { onConflict: "source_event_id", ignoreDuplicates: true });
  if (write.error || !isDeepStrictEqual(await readOrderReview(scope), next)) throw new Error("ORDER_REVIEW_CONFLICT");
  return next;
}
