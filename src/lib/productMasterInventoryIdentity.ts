import type { ShoplingStockProductKind } from "@/lib/inventoryStockControl";

const DEFAULT_PRODUCT_MASTER_URL =
  "https://commerce-os-product-master.vercel.app";
const BARCODE_PATTERN = /^B[A-Z]{1,2}\d+-\d+$/;

export type ProductMasterInventoryIdentity = {
  barcode: string;
  catalogBarcode?: string;
  state: "READY" | "MISSING" | "CONFLICT";
  reason: string | null;
  skuId: string | null;
  productId: string | null;
  modelNo: string | null;
  productName: string | null;
  optionName: string | null;
  productKind: ShoplingStockProductKind | null;
  activeSkuCount: number;
};

type IdentityPayload = {
  ok?: boolean;
  items?: unknown;
  message?: string;
  error?: string;
};

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").trim();
}

export function normalizeInventoryBarcode(value: unknown) {
  const normalized = text(value)
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\s+/g, "");
  return BARCODE_PATTERN.test(normalized) ? normalized : "";
}

export function normalizeInventoryBarcodes(values: unknown[], max = 100) {
  const output: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const barcode = normalizeInventoryBarcode(value);
    if (!barcode || seen.has(barcode)) continue;
    seen.add(barcode);
    output.push(barcode);
    if (output.length >= Math.max(1, Math.min(500, max))) break;
  }
  return output;
}

function connection() {
  const secret = process.env.PRODUCT_MASTER_INTEGRATION_SECRET?.trim();
  if (!secret) throw new Error("PRODUCT_MASTER_INTEGRATION_SECRET_REQUIRED");
  const baseUrl = (
    process.env.PRODUCT_MASTER_BASE_URL?.trim() || DEFAULT_PRODUCT_MASTER_URL
  ).replace(/\/$/, "");
  if (!/^https:\/\//.test(baseUrl)) {
    throw new Error("PRODUCT_MASTER_BASE_URL_INVALID");
  }
  return { baseUrl, secret };
}

function normalizeIdentity(value: unknown): ProductMasterInventoryIdentity | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const barcode = normalizeInventoryBarcode(row.barcode);
  const state = text(row.state).toUpperCase();
  const productKind = text(row.productKind).toUpperCase();
  if (!barcode || !["READY", "MISSING", "CONFLICT"].includes(state)) return null;
  const kind: ShoplingStockProductKind | null =
    productKind === "SINGLE" || productKind === "OPTION"
      ? productKind
      : null;
  return {
    barcode,
    ...(text(row.catalogBarcode) ? { catalogBarcode: text(row.catalogBarcode) } : {}),
    state: state as ProductMasterInventoryIdentity["state"],
    reason: text(row.reason) || null,
    skuId: text(row.skuId) || null,
    productId: text(row.productId) || null,
    modelNo: text(row.modelNo).toUpperCase() || null,
    productName: text(row.productName) || null,
    optionName: text(row.optionName) || null,
    productKind: kind,
    activeSkuCount: Math.max(0, Math.round(Number(row.activeSkuCount) || 0)),
  };
}

export function loadProductMasterInventoryIdentities(inputBarcodes: unknown[]) {
  return readInventoryIdentities(inputBarcodes);
}

async function readInventoryIdentities(
  inputBarcodes: unknown[],
  lookupBy?: "warehouseLocation",
): Promise<ProductMasterInventoryIdentity[]> {
  const barcodes = normalizeInventoryBarcodes(inputBarcodes, 100);
  if (!barcodes.length) return [];
  const { baseUrl, secret } = connection();
  const response = await fetch(`${baseUrl}/api/integrations/inventory-identities`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-commerce-os-integration-secret": secret,
    },
    body: JSON.stringify({ barcodes, lookupBy }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json().catch(() => ({}))) as IdentityPayload;
  if (!response.ok || payload.ok !== true || !Array.isArray(payload.items)) {
    throw new Error(
      payload.message ||
        payload.error ||
        `PRODUCT_MASTER_INVENTORY_IDENTITIES_FAILED:${response.status}`,
    );
  }
  const normalized = payload.items
    .map(normalizeIdentity)
    .filter((item): item is ProductMasterInventoryIdentity => Boolean(item));
  const byBarcode = new Map(normalized.map((item) => [item.barcode, item] as const));
  return barcodes.map((barcode) => {
    const item = byBarcode.get(barcode);
    if (!item) {
      return {
        barcode,
        state: "CONFLICT" as const,
        reason: "IDENTITY_RESPONSE_MISSING",
        skuId: null,
        productId: null,
        modelNo: null,
        productName: null,
        optionName: null,
        productKind: null,
        activeSkuCount: 0,
      };
    }
    if (item.state === "READY" && !item.productKind) {
      return { ...item, state: "CONFLICT" as const, reason: "PRODUCT_KIND_MISSING" };
    }
    return item;
  });
}

// The core ledger also matches categories and option labels. Keep only models
// whose own name or number matches, then verify each option's canonical identity.
export async function searchProductMasterInventoryIdentities(query: string) {
  const term = text(query).toLowerCase();
  if (term.length < 2 || term.length > 80 || !/[\p{L}\p{N}]/u.test(term))
    return { identities: [], truncated: false };
  const matches = (name: unknown, model: unknown) =>
    [name, model].some(value => text(value).toLowerCase().includes(term));
  const { baseUrl, secret } = connection();
  const codes = new Set<string>();
  const limit = 100;
  let page = 1;
  let pages: number;
  do {
    const params = new URLSearchParams({
      search: term.replace(/[\\%_]/g, "\\$&"),
      page: String(page),
      pageSize: "100",
    });
    const res = await fetch(baseUrl + "/api/integrations/core-page?" + params, {
      headers: { accept: "application/json", "x-commerce-os-integration-secret": secret },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    const data = await res.json();
    if (!res.ok || data?.ok !== true || !Array.isArray(data.products) ||
        !Number.isInteger(data.pageCount) || data.pageCount < 1 || data.page !== page)
      throw new Error("PRODUCT_MASTER_SEARCH_UNAVAILABLE");
    pages = data.pageCount;
    for (const product of data.products) {
      if (!matches(product.productName, product.modelNumber) || !Array.isArray(product.barcodes)) continue;
      for (const value of product.barcodes) {
        const code = normalizeInventoryBarcode(value);
        if (code) codes.add(code);
        if (codes.size > limit) break;
      }
      if (codes.size > limit) break;
    }
    page++;
  } while (page <= pages && codes.size <= limit);
  const rows = await loadProductMasterInventoryIdentities([...codes].slice(0, limit));
  return {
    identities: rows.filter(row => row.state === "CONFLICT" || matches(row.productName, row.modelNo)),
    truncated: codes.size > limit,
  };
}

export async function requireProductMasterInventoryIdentity(barcode: unknown, lookupBy?: "warehouseLocation") {
  const normalized = normalizeInventoryBarcode(barcode);
  if (!normalized) throw new Error("INVENTORY_BARCODE_INVALID");
  const [identity] = await readInventoryIdentities([normalized], lookupBy);
  if (!identity || identity.state !== "READY" || !identity.productKind) {
    throw new Error(
      `INVENTORY_BARCODE_IDENTITY_BLOCKED:${normalized}:${identity?.reason || identity?.state || "UNKNOWN"}`,
    );
  }
  return identity;
}
