import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AnalyticsMonth, BcodeProductLabel } from "@/lib/bcodeSalesClaims";
import { bcodeAnalyticsAccountKey } from "@/lib/bcodeSalesClaimsReport";
import { loadProductPlanningSnapshot } from "@/lib/productDecisionLiveRefresh";

type LabelRow = {
  barcode: string;
  modelNo?: string | null;
  productName: string;
  optionName?: string | null;
};
type Catalog = { asOf: string; labels: Map<string, BcodeProductLabel> };

export function buildBcodeLabelCatalog(
  products: LabelRow[],
  generatedAt: string,
): Catalog {
  if (
    !Array.isArray(products) ||
    !products.length ||
    !Number.isFinite(Date.parse(generatedAt))
  ) {
    throw new Error("BCODE_LABEL_CATALOG_INVALID");
  }
  const labels = new Map<string, BcodeProductLabel>();
  const seen = new Set<string>();
  for (const p of products) {
    const code = p.barcode?.normalize("NFKC").trim().toUpperCase();
    if (!code || !/^B[A-Z]{2}\d+-\d+$/.test(code)) continue;
    if (seen.has(code)) {
      labels.delete(code);
      continue;
    }
    seen.add(code);
    const modelNo = p.modelNo?.trim() || "";
    const modelName = p.productName?.trim();
    const optionName = p.optionName?.trim();
    if (modelName && optionName)
      labels.set(code, { modelNo, modelName, optionName });
  }
  return { asOf: new Date(generatedAt).toISOString(), labels };
}

const defaultMaster = "https://commerce-os-product-master.vercel.app";
let cached: {
  key: string;
  expires: number;
  task: Promise<Catalog | null>;
} | null = null;

async function loadCatalog(
  account: string,
  localCopy: boolean,
  baseUrl: string,
) {
  if (localCopy) {
    const path = join(
      process.cwd(),
      ".bcode-analytics",
      account,
      "product-master-labels.json",
    );
    const snapshot = JSON.parse(await readFile(path, "utf8"));
    if (snapshot.source !== "product-master" || snapshot.baseUrl !== baseUrl)
      throw new Error("BCODE_LABEL_SOURCE_INVALID");
    return buildBcodeLabelCatalog(snapshot.products, snapshot.generatedAt);
  }
  const snapshot = await loadProductPlanningSnapshot();
  return buildBcodeLabelCatalog(snapshot.products, snapshot.generatedAt);
}

export async function withBcodeProductLabels(
  report: AnalyticsMonth,
): Promise<AnalyticsMonth> {
  if (!report.days.length)
    return { ...report, productLabels: {}, productLabelsAsOf: null };
  const account = bcodeAnalyticsAccountKey();
  const baseUrl = (
    process.env.PRODUCT_MASTER_BASE_URL?.trim() || defaultMaster
  ).replace(/\/$/, "");
  const localCopy =
    process.env.NODE_ENV === "development" &&
    !process.env.VERCEL &&
    !process.env.PRODUCT_MASTER_INTEGRATION_SECRET?.trim();
  const key = JSON.stringify([account, baseUrl, localCopy]);
  if (!cached || cached.key !== key || Date.now() >= cached.expires) {
    const entry = {
      key,
      expires: Date.now() + 300_000,
      task: loadCatalog(account, localCopy, baseUrl).catch(() => {
        entry.expires = Date.now() + 15_000;
        return null;
      }),
    };
    cached = entry;
  }
  const catalog = await cached.task;
  const productLabels: Record<string, BcodeProductLabel> = {};
  if (catalog)
    for (const code of Object.keys(report.products)) {
      const label = catalog.labels.get(code);
      if (label) productLabels[code] = label;
    }
  return { ...report, productLabels, productLabelsAsOf: catalog?.asOf ?? null };
}
