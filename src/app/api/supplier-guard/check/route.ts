import { decideSupplier } from "../../../../../public/product-launch-tracker-app/lib/supplier-identity.mjs";
import { resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";
import { policyErrorResponse, readSupplierRegistry } from "@/lib/supplierPurchaseRegistry";

export async function POST(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });
  const body = await request.json().catch(() => null);
  const items: unknown = body?.items;
  if (!Array.isArray(items) || !items.length || items.length > 100 ||
      !items.every((item) => item && typeof item.link === "string" && item.link.length <= 4000 &&
        typeof item.name === "string" && item.name.length <= 200)) {
    return Response.json({ ok: false, message: "확인할 상품 입력을 확인하세요." }, { status: 400 });
  }
  try {
    const { registry } = await readSupplierRegistry();
    const decisions = items.map(({ link, name }) => decideSupplier(registry, link, name));
    return Response.json({ ok: true, decisions }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return policyErrorResponse(error) ?? Response.json({ ok: false, message: "주문불가 여부를 확인할 수 없습니다." }, { status: 503 });
  }
}
