export const MONTHLY_PRICE_MAX = 100_000_000;
export type PriceValues = { sellPrice: number; purchasePrice: number; consumerPrice: number };
export type MonthlyObservedPrice = PriceValues & { mallKey: string; source: string };
export type MonthlyLinkedMarketRow = {
  mallKey: string;
  status: string;
  mallProductCode: string;
  mallProductName: string;
  sellPrice: number;
  source: "registered_shop_table";
};
export type MonthlyObservation = {
  goodsKey: string;
  pageUrl: string;
  observedAt: number;
  rows: MonthlyObservedPrice[];
  marketPageUrl?: string;
  marketObservedAt?: number;
  marketEvidence?: "REGISTERED_SHOP_TABLE";
  marketRows?: MonthlyLinkedMarketRow[];
};

export function monthlyRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function monthlyMoney(value: unknown, zero = false): number {
  if (typeof value === "boolean" || value === null || value === undefined || value === "") throw new Error("MONTHLY_PRICE_VALUE_MISSING");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < (zero ? 0 : 1) || n > MONTHLY_PRICE_MAX) throw new Error("MONTHLY_PRICE_VALUE_INVALID");
  return n;
}

const pricePageOrigins = new Set(["https://kt.shopling.co.kr", "https://a.shopling.co.kr"]);

export function monthlyValidateObservation(value: unknown, goodsKey: string, now = Date.now()): MonthlyObservation {
  const input = monthlyRecord(value);
  const time = Number(input.observedAt);
  let url: URL;
  try { url = new URL(String(input.pageUrl)); } catch { throw new Error("MONTHLY_PRICE_BROWSER_IDENTITY_INVALID"); }
  if (input.goodsKey !== goodsKey || !pricePageOrigins.has(url.origin) || url.pathname !== "/prod/prodShopInfo.phtml" || url.searchParams.get("mode") !== "price_chg" || url.searchParams.get("prod_id") !== goodsKey || !Number.isFinite(time) || time > now + 5000 || now - time > 30_000) throw new Error("MONTHLY_PRICE_BROWSER_EVIDENCE_STALE");
  if (!Array.isArray(input.rows) || !input.rows.length || input.rows.length > 100) throw new Error("MONTHLY_PRICE_BROWSER_ROWS_REQUIRED");
  const rows = input.rows.map((raw) => {
    const row = monthlyRecord(raw), mallKey = String(row.mallKey ?? ""), source = String(row.source ?? "");
    if (!/^SMALL_\d{5}$/.test(mallKey) || !["header", "input_name"].includes(source)) throw new Error("MONTHLY_PRICE_BROWSER_MAPPING_AMBIGUOUS");
    return { mallKey, source, sellPrice: monthlyMoney(row.sellPrice, true), purchasePrice: monthlyMoney(row.purchasePrice, true), consumerPrice: monthlyMoney(row.consumerPrice, true) };
  });
  let marketRows: MonthlyLinkedMarketRow[] | undefined;
  let marketPageUrl: string | undefined;
  let marketObservedAt: number | undefined;
  let marketEvidence: "REGISTERED_SHOP_TABLE" | undefined;
  if (input.marketRows !== undefined) {
    if (!Array.isArray(input.marketRows) || input.marketRows.length > 1000) throw new Error("MONTHLY_PRICE_MARKET_ROWS_INVALID");
    const marketTime = Number(input.marketObservedAt);
    let marketUrl: URL;
    try { marketUrl = new URL(String(input.marketPageUrl)); } catch { throw new Error("MONTHLY_PRICE_MARKET_BROWSER_IDENTITY_INVALID"); }
    if (
      input.marketEvidence !== "REGISTERED_SHOP_TABLE" ||
      !pricePageOrigins.has(marketUrl.origin) ||
      marketUrl.href === url.href ||
      (
        marketUrl.pathname === "/prod/prodShopInfo.phtml" &&
        marketUrl.searchParams.get("mode") === "price_chg" &&
        marketUrl.searchParams.get("prod_id") === goodsKey
      ) ||
      !Number.isFinite(marketTime) ||
      marketTime > now + 5000 ||
      now - marketTime > 30_000
    ) throw new Error("MONTHLY_PRICE_MARKET_BROWSER_EVIDENCE_STALE");
    marketRows = input.marketRows.map((raw) => {
      const row = monthlyRecord(raw), mallKey = String(row.mallKey ?? ""), source = String(row.source ?? "");
      const status = String(row.status ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
      const mallProductCode = String(row.mallProductCode ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
      const mallProductName = String(row.mallProductName ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
      if (
        !/^SMALL_\d{5}$/.test(mallKey) ||
        source !== "registered_shop_table" ||
        !status ||
        status.length > 40 ||
        !mallProductCode ||
        mallProductCode.length > 120 ||
        mallProductName.length > 500
      ) throw new Error("MONTHLY_PRICE_MARKET_ROWS_INVALID");
      return { mallKey, status, mallProductCode, mallProductName, sellPrice: monthlyMoney(row.sellPrice, true), source: "registered_shop_table" as const };
    });
    marketPageUrl = marketUrl.href;
    marketObservedAt = marketTime;
    marketEvidence = "REGISTERED_SHOP_TABLE";
  }
  return {
    goodsKey,
    pageUrl: url.href,
    observedAt: time,
    rows,
    ...(marketRows !== undefined ? { marketRows, marketPageUrl, marketObservedAt, marketEvidence } : {}),
  };
}

export function samePrices(a: PriceValues, b: PriceValues) {
  return a.sellPrice === b.sellPrice && a.purchasePrice === b.purchasePrice && a.consumerPrice === b.consumerPrice;
}

export function monthlyMallPrices(observation: MonthlyObservation, mallKey: string): PriceValues {
  const rows = observation.rows.filter((row) => row.mallKey === mallKey);
  if (!rows.length) throw new Error("MONTHLY_PRICE_MALL_CURRENT_PRICE_REQUIRED");
  if (rows.some((row) => row.sellPrice < 0)) throw new Error("MONTHLY_PRICE_MALL_CURRENT_PRICE_REQUIRED");
  if (rows.some((row) => !samePrices(row, rows[0]))) throw new Error("MONTHLY_PRICE_MALL_ACCOUNT_CONFLICT");
  return { sellPrice: rows[0].sellPrice, purchasePrice: rows[0].purchasePrice, consumerPrice: rows[0].consumerPrice };
}
