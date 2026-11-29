import { resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";
import { assertPurchaseLinksAllowed } from "@/lib/supplierPurchaseGuard";
import { policyErrorResponse } from "@/lib/supplierPurchaseRegistry";

export async function POST(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });
  const body = await request.json().catch(() => null);
  const offers: unknown = body?.offerIds;
  if (!Array.isArray(offers) || !offers.length || offers.length > 500 || !offers.every((id) => typeof id === "string" && /^\d{1,20}$/.test(id))) {
    return Response.json({ ok: false, message: "검사할 발주 상품번호를 확인하세요." }, { status: 400 });
  }
  try {
    await assertPurchaseLinksAllowed(offers.map((id) => `https://detail.1688.com/offer/${id}.html`));
    return Response.json({ ok: true, offerIds: offers, externalOrderExecuted: false }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return policyErrorResponse(error) ?? Response.json({ ok: false, message: "장바구니 전 주문불가 목록 확인에 실패했습니다." }, { status: 503 });
  }
}
