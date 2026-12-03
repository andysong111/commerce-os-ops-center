import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { ShoplingStockProductKind } from "@/lib/inventoryStockControl";
import {
  normalizeInventoryStockBand,
  type InventoryStockBand,
} from "@/lib/inventoryStockBulkInput";

export const INVENTORY_STOCK_ESTIMATE_BASELINE_OPERATION_TYPE =
  "INVENTORY_STOCK_ESTIMATE_BASELINE_EVENT";

const READ_PAGE = 400;
const BARCODE_PATTERN = /^B[A-Z]{1,2}\d+-\d+$/;

export type InventoryStockEstimateBaselineEvent = {
  eventId: string;
  barcode: string;
  productKind: ShoplingStockProductKind;
  modelNo: string | null;
  estimatedQuantity: number | null;
  stockBand: InventoryStockBand | null;
  occurredAt: string;
  note: string;
};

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

function barcode(value: unknown) {
  const normalized = text(value)
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\s+/g, "");
  return BARCODE_PATTERN.test(normalized) ? normalized : "";
}

function iso(value: unknown) {
  const parsed = Date.parse(text(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function productKind(value: unknown): ShoplingStockProductKind | null {
  const normalized = text(value).toUpperCase();
  return normalized === "OPTION" || normalized === "SINGLE"
    ? normalized
    : null;
}

function nonnegativeQuantity(value: unknown) {
  if (value === null || value === undefined || text(value) === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 1_000_000
    ? parsed
    : null;
}

function snapshot(row: StoredOperationRow) {
  const result = object(row.result_snapshot);
  const nested = object(result.snapshot);
  if (Object.keys(nested).length) return nested;
  const input = object(row.input_snapshot);
  return Object.keys(input).length ? input : result;
}

function eventFrom(row: StoredOperationRow) {
  const source = snapshot(row);
  const eventId = text(source.eventId) || text(row.source_event_id);
  const normalizedBarcode = barcode(source.barcode);
  const kind = productKind(source.productKind);
  const estimatedQuantity = nonnegativeQuantity(source.estimatedQuantity);
  const stockBand = normalizeInventoryStockBand(source.stockBand);
  const occurredAt = iso(source.occurredAt) || iso(row.started_at);
  if (
    !eventId ||
    !normalizedBarcode ||
    !kind ||
    (estimatedQuantity === null && stockBand === null) ||
    !occurredAt
  ) {
    return null;
  }
  return {
    eventId,
    barcode: normalizedBarcode,
    productKind: kind,
    modelNo: text(source.modelNo) || null,
    estimatedQuantity,
    stockBand,
    occurredAt,
    note: text(source.note).slice(0, 500),
  } satisfies InventoryStockEstimateBaselineEvent;
}

export function normalizeInventoryStockEstimateInput(input: {
  eventId?: unknown;
  barcode?: unknown;
  productKind?: unknown;
  modelNo?: unknown;
  estimatedQuantity?: unknown;
  stockBand?: unknown;
  occurredAt?: unknown;
  note?: unknown;
}): InventoryStockEstimateBaselineEvent {
  const eventId = text(input.eventId);
  const normalizedBarcode = barcode(input.barcode);
  const kind = productKind(input.productKind);
  const estimatedQuantity = nonnegativeQuantity(input.estimatedQuantity);
  const stockBand = normalizeInventoryStockBand(input.stockBand);
  const occurredAt = input.occurredAt
    ? iso(input.occurredAt)
    : new Date().toISOString();
  if (!eventId) throw new TypeError("INVENTORY_STOCK_ESTIMATE_EVENT_ID_REQUIRED");
  if (!normalizedBarcode) throw new TypeError("INVENTORY_STOCK_ESTIMATE_BARCODE_INVALID");
  if (!kind) throw new TypeError("INVENTORY_STOCK_ESTIMATE_PRODUCT_KIND_INVALID");
  if (estimatedQuantity === null && stockBand === null) {
    throw new TypeError("INVENTORY_STOCK_ESTIMATE_VALUE_INVALID");
  }
  if (!occurredAt) throw new TypeError("INVENTORY_STOCK_ESTIMATE_OCCURRED_AT_INVALID");
  return {
    eventId,
    barcode: normalizedBarcode,
    productKind: kind,
    modelNo: text(input.modelNo) || null,
    estimatedQuantity,
    stockBand,
    occurredAt,
    note: text(input.note).slice(0, 500),
  };
}

export async function loadLatestInventoryStockEstimates(barcodes?: string[]) {
  const admin = await createSupabaseAdminClient();
  if (!admin) throw new Error("SUPABASE_ADMIN_NOT_CONFIGURED");
  const latest = new Map<string, InventoryStockEstimateBaselineEvent>();
  const groups: (string[] | undefined)[] = [];
  if (!barcodes) groups.push(undefined);
  else for (let i = 0; i < barcodes.length; i += 80) groups.push(barcodes.slice(i, i + 80));
  for (const group of groups) {
    for (let offset = 0; ; offset += READ_PAGE) {
      const query = admin.from("commerce_operation_runs")
        .select("source_event_id,input_snapshot,result_snapshot,started_at")
        .eq("operation_type", INVENTORY_STOCK_ESTIMATE_BASELINE_OPERATION_TYPE).eq("status", "SUCCEEDED");
      if (group) query.in("correlation_id", group.map(code => `inventory-stock:${code}`));
      const result = await query.order("started_at").order("source_event_id").range(offset, offset + READ_PAGE - 1);
      if (result.error || !Array.isArray(result.data)) throw new Error("INVENTORY_STOCK_ESTIMATE_READ_FAILED");
      for (const row of result.data) {
        const event = eventFrom(row);
        if (!event) throw new Error("INVENTORY_STOCK_ESTIMATE_AUTHORITY_INCOMPLETE");
        const previous = latest.get(event.barcode);
        if (!previous || event.occurredAt >= previous.occurredAt) latest.set(event.barcode, event);
      }
      if (result.data.length < READ_PAGE) break;
    }
  }
  if (latest.size) {
    const { loadReceiptStockHeads } = await import("./receiptStockStore");
    for (const code of (await loadReceiptStockHeads([...latest.keys()])).keys()) latest.delete(code);
  }
  return latest;
}
