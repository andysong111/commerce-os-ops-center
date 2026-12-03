import { timingSafeEqual } from "node:crypto";
import { readFixedSellingCosts } from "@/lib/fixedSellingCostStore";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

export async function GET(request: Request) {
  const expected = Buffer.from(process.env.PRODUCT_MASTER_INTEGRATION_SECRET?.trim() ?? "");
  const supplied = Buffer.from(request.headers.get("x-commerce-os-integration-secret")?.trim() ?? "");
  if (!expected.length || expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
    return Response.json({ ok: false }, { status: 401, headers });
  }
  try {
    const costs = await readFixedSellingCosts();
    return Response.json({ ok: true, rows: costs.map(({ barcode, unit_cost_krw }) => ({ barcode, unit_cost_krw })) }, { headers });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
