import { readFixedSellingCosts, saveFixedSellingCost } from "@/lib/fixedSellingCostStore";
import { resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };
export async function GET(request: Request) {
  const identity = await resolveProductLaunchIdentity(request, { requireSameOrigin: false });
  if (!identity.ok) return Response.json(identity.body, { status: identity.status, headers });
  try {
    return Response.json({ ok: true, rows: await readFixedSellingCosts() }, { headers });
  } catch {
    return Response.json({ ok: false, message: "고정 판매원가를 조회하지 못했습니다." }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status, headers });
  try {
    const data = await request.json();
    return Response.json({ ok: true, row: await saveFixedSellingCost(data) }, { headers });
  } catch (error) {
    const message = error instanceof Error && /[가-힣]/.test(error.message) ? error.message : "B코드의 상품 마스터 연결과 입력값을 확인해 주세요.";
    return Response.json({ ok: false, message }, { status: 409, headers });
  }
}
