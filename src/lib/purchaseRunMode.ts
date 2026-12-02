import { createHash } from "node:crypto";
import { isPurchaseRunCycleBasis, type PurchaseRunCycleBasis } from "./purchaseRunCycle.ts";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const operation = "PURCHASE_RUN_CREATION_MODE";
export type ManualPurchaseRun = {
  mode: "manual";
  draftId: string;
  cycle: PurchaseRunCycleBasis;
  cashLimitKrw: number | null;
  sourcingBudgetPercent: number;
  createdAt: string;
};

async function database() {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("PURCHASE_RUN_MODE_UNAVAILABLE");
  return db;
}

function manualRun(value: unknown): ManualPurchaseRun {
  const run = value as ManualPurchaseRun;
  if (
    run?.mode !== "manual" ||
    !isPurchaseRunCycleBasis(run.cycle) ||
    run.draftId !== manualPurchaseDraftId(run.cycle.cycleStartDate) ||
    !Number.isFinite(Date.parse(run.createdAt)) ||
    !(run.cashLimitKrw === null || (Number.isSafeInteger(run.cashLimitKrw) && run.cashLimitKrw >= 0)) ||
    !Number.isInteger(run.sourcingBudgetPercent) ||
    run.sourcingBudgetPercent < 0 ||
    run.sourcingBudgetPercent > 100
  ) {
    throw new Error("PURCHASE_RUN_MODE_INVALID");
  }
  return run;
}

export function manualPurchaseDraftId(date: string) {
  return (
    "fast-purchase-draft:dec0de" +
    createHash("sha256")
      .update("manual-purchase-run-v1:" + date)
      .digest("hex")
      .slice(0, 14)
  );
}

export async function loadManualPurchaseRun(draftId: string) {
  if (!draftId.startsWith("fast-purchase-draft:dec0de")) return null;
  const { data, error } = await (await database())
    .from("commerce_operation_runs")
    .select("result_snapshot")
    .eq("operation_type", operation)
    .eq("correlation_id", draftId)
    .maybeSingle();
  if (error) throw new Error("PURCHASE_RUN_MODE_UNAVAILABLE");
  return data ? manualRun((data as Record<string, unknown>).result_snapshot) : null;
}

export async function loadManualPurchaseRuns() {
  const db = await database();
  const runs: ManualPurchaseRun[] = [];
  for (let from = 0; ; from += 250) {
    const { data, error } = await db
      .from("commerce_operation_runs")
      .select("result_snapshot")
      .eq("operation_type", operation)
      .eq("source", "manual")
      .order("source_event_id")
      .range(from, from + 249);
    if (error || !Array.isArray(data)) throw new Error("PURCHASE_RUN_MODE_UNAVAILABLE");
    runs.push(...data.map((row) => manualRun(row.result_snapshot)));
    if (data.length < 250) return runs;
  }
}

// The unique event for this date arbitrates concurrent starts without replacing either draft.
export async function claimPurchaseRunMode(date: string, run: ManualPurchaseRun | null) {
  const db = await database();
  const id = "purchase-run-creation-mode:" + date;
  const mode = run ? "manual" : "automatic";
  const { error } = await db.from("commerce_operation_runs").upsert(
    {
      operation_type: operation,
      source_event_id: id,
      correlation_id: run?.draftId ?? id,
      source: mode,
      status: "SUCCEEDED",
      actor_type: "OPS_OPERATOR",
      result_snapshot: run ?? { mode },
    },
    { onConflict: "source_event_id", ignoreDuplicates: true },
  );
  if (error) throw new Error("PURCHASE_RUN_MODE_UNAVAILABLE");
  const saved = await db
    .from("commerce_operation_runs")
    .select("source,result_snapshot")
    .eq("source_event_id", id)
    .maybeSingle();
  if (saved.error || !saved.data) throw new Error("PURCHASE_RUN_MODE_UNAVAILABLE");
  const row = saved.data as Record<string, unknown>;
  if (row.source !== mode) throw new Error("PURCHASE_RUN_MODE_ALREADY_SELECTED");
  return run ? manualRun(row.result_snapshot) : null;
}
