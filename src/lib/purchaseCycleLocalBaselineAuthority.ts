import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const RESET_OPERATION_TYPE = "INVENTORY_STOCKOUT_RESET_EVENT";
const STOCKTAKE_OPERATION_TYPE = "INVENTORY_STOCKTAKE_BASELINE_EVENT";
const READ_LIMIT = 10_000;
const BARCODE_PATTERN = /^B[A-Z]{1,2}\d+-\d+$/;

type StoredOperationRow = {
  source_event_id?: unknown;
  input_snapshot?: unknown;
  result_snapshot?: unknown;
  started_at?: unknown;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

function normalizedBarcode(value: unknown) {
  const normalized = text(value)
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\s+/g, "");
  return BARCODE_PATTERN.test(normalized) ? normalized : "";
}

function validIso(value: unknown) {
  const parsed = Date.parse(text(value));
  return Number.isFinite(parsed);
}

function snapshot(row: StoredOperationRow) {
  const result = object(row.result_snapshot);
  const nested = object(result.snapshot);
  if (Object.keys(nested).length) return nested;
  const input = object(row.input_snapshot);
  return Object.keys(input).length ? input : result;
}

function validCommonAuthority(row: StoredOperationRow) {
  const source = snapshot(row);
  const eventId = text(source.eventId) || text(row.source_event_id);
  const productKind = text(source.productKind).toUpperCase();
  const occurredAt = source.occurredAt ?? row.started_at;
  return Boolean(
    eventId &&
      normalizedBarcode(source.barcode) &&
      (productKind === "OPTION" || productKind === "SINGLE") &&
      validIso(occurredAt),
  );
}

function validStocktakeAuthority(row: StoredOperationRow) {
  if (!validCommonAuthority(row)) return false;
  const source = snapshot(row);
  const quantity = Number(source.baselineQuantity);
  return (
    Number.isSafeInteger(quantity) &&
    (quantity >= 1 || (source.observationSource === "PICKING_COUNT" && source.baselineQuantity === 0)) &&
    quantity <= 1_000_000
  );
}

async function readAuthorityRows(operationType: string) {
  const admin = await createSupabaseAdminClient();
  if (!admin) throw new Error("SUPABASE_ADMIN_NOT_CONFIGURED");
  const rows: StoredOperationRow[] = [];
  const pageSize = 500;
  for (let offset = 0; offset < READ_LIMIT; offset += pageSize) {
    const query = admin.from("commerce_operation_runs")
      .select("source_event_id,input_snapshot,result_snapshot,started_at,status")
      .eq("operation_type", operationType).eq("status", "SUCCEEDED").order("source_event_id");
    const result = offset === 0 ? await query.limit(pageSize) : await query.range(offset, offset + pageSize - 1);
    if (result.error || !Array.isArray(result.data)) {
      throw new Error(`PURCHASE_CYCLE_LOCAL_BASELINE_READ_FAILED:${operationType}:${result.error?.message ?? "NON_ARRAY_DATA"}`);
    }
    rows.push(...result.data as StoredOperationRow[]);
    if (result.data.length < pageSize) return rows;
  }
  throw new Error(`PURCHASE_CYCLE_LOCAL_BASELINE_TRUNCATED:${operationType}`);
}

/**
 * Purchase-cycle natural accumulation is safe only when an absent exact row is
 * confirmed absence, not a local authoritative baseline that was silently
 * dropped by a tolerant parser. This preflight is read-only and fail-closed.
 */
export async function assertPurchaseCycleLocalBaselineAuthorityReadable() {
  const [resetRows, stocktakeRows] = await Promise.all([
    readAuthorityRows(RESET_OPERATION_TYPE),
    readAuthorityRows(STOCKTAKE_OPERATION_TYPE),
  ]);
  if (resetRows.some((row) => !validCommonAuthority(row))) {
    throw new Error("PURCHASE_CYCLE_LOCAL_RESET_INCOMPLETE");
  }
  if (stocktakeRows.some((row) => !validStocktakeAuthority(row))) {
    throw new Error("PURCHASE_CYCLE_LOCAL_STOCKTAKE_INCOMPLETE");
  }
  return {
    resetCount: resetRows.length,
    stocktakeCount: stocktakeRows.length,
  };
}
