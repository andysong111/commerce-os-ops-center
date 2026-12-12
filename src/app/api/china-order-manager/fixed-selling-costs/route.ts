import { readFixedSellingCosts, saveFixedSellingCost } from "@/lib/fixedSellingCostStore";
import { fixedCostProductScope } from "@/lib/fixedRegistrationCosts";
import { normalizeInventoryBarcode } from "@/lib/productMasterInventoryIdentity";
import { readProductLaunchNormalizedItem } from "@/lib/productLaunchTrackerNormalizedStore";
import { getProductLaunchAdminConfig, resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";

export const dynamic = "force-dynamic";
const headers = { "cache-control": "no-store" };

async function productCodes(ownerId: string, itemId: string) {
  if (!itemId.trim() || itemId.length > 180) throw new Error("상품상세를 다시 열어 주세요.");
  const config = getProductLaunchAdminConfig();
  if (!config.ok) throw new Error(config.body.message);
  const item = await readProductLaunchNormalizedItem(config.value, ownerId, itemId);
  if (!item) throw new Error("저장된 출시 상품을 찾을 수 없습니다.");
  const { codes, options } = fixedCostProductScope(item);
  // A single-item draft can already have its inventory code before its first option is added.
  const candidates = options.length ? codes : [item.barcode || item.warehouseLocation];
  return [...new Set(candidates.map(normalizeInventoryBarcode).filter(Boolean))];
}

export async function GET(request: Request) {
  const identity = await resolveProductLaunchIdentity(request, { requireSameOrigin: false });
  if (!identity.ok) return Response.json(identity.body, { status: identity.status, headers });
  try {
    const itemId = new URL(request.url).searchParams.get("itemId");
    const codes = itemId === null ? undefined : await productCodes(identity.value.userId, itemId);
    return Response.json({ ok: true, codes, rows: await readFixedSellingCosts(codes) }, { headers });
  } catch {
    return Response.json({ ok: false, message: "고정 판매원가를 조회하지 못했습니다." }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status, headers });
  try {
    const data = await request.json();
    const itemId = new URL(request.url).searchParams.get("itemId");
    if (itemId !== null) {
      const codes = await productCodes(identity.value.userId, itemId);
      if (!codes.includes(normalizeInventoryBarcode(data.barcode))) {
        throw new Error("이 상품에 저장된 B코드가 변경되었습니다. 상품상세를 다시 열어 주세요.");
      }
    }
    return Response.json({ ok: true, row: await saveFixedSellingCost(data) }, { headers });
  } catch (error) {
    const message = error instanceof Error && /[가-힣]/.test(error.message) ? error.message : "B코드의 상품 마스터 연결과 입력값을 확인해 주세요.";
    return Response.json({ ok: false, message }, { status: 409, headers });
  }
}
