import { buildAnalyticsMonth, sourceId } from "@/lib/bcodeSalesClaims";
import type { ShoplingRawRow } from "@/lib/shopling/shoplingNormalize";
import {
  splitShoplingDateRange,
  type ShoplingReadClient,
  type ShoplingDateRange,
} from "@/lib/shopling/shoplingReadClient";

function daysBefore(day: string, count: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - count);
  return date.toISOString().slice(0, 10);
}

export async function collectAnalyticsMonth(
  client: Pick<ShoplingReadClient, "read" | "readRanges" | "readProductsByIds">,
  range: ShoplingDateRange,
) {
  const options = { analytics: true };
  const orders = await client.readRanges(
    "orders",
    splitShoplingDateRange(range.start, range.end, 7),
    options,
  );
  const claims: ShoplingRawRow[] = await client.read("claims", range, options);
  const known = new Set(orders.map((r) => sourceId(r.ord_no)));
  const pending = new Set(
    claims.map((r) => sourceId(r.ord_no)).filter((id) => id && !known.has(id)),
  );
  const older: ShoplingRawRow[] = [];
  // A December return can refer to a November sale. These rows only establish identity.
  const previous = splitShoplingDateRange(
    daysBefore(range.start, 42),
    daysBefore(range.start, 1),
    7,
  );
  for (const week of previous.reverse()) {
    if (!pending.size) break;
    const batch: ShoplingRawRow[] = await client.read("orders", week, options);
    const matched = batch.filter((r) => pending.has(sourceId(r.ord_no)));
    older.push(...matched);
    for (const r of matched) pending.delete(sourceId(r.ord_no));
  }
  const ids = new Set(
    [...orders, ...claims, ...older]
      .map((r) => sourceId(r.prod_id))
      .filter(Boolean),
  );
  const products = await client.readProductsByIds([...ids]);
  return buildAnalyticsMonth(
    range,
    orders,
    claims,
    products,
    older,
    new Date().toISOString(),
  );
}
