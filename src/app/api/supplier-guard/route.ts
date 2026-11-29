import { isSameOriginOpsRequest, temporaryOpsIdentity } from "@/lib/opsLoginBypass";
import { getOpsCurrentUser } from "@/lib/supabase/currentUser";
import { changeSupplierRegistry, policyErrorResponse, readSupplierRegistry, recordObservedSupplier } from "@/lib/supplierPurchaseRegistry";

export const dynamic = "force-dynamic";

async function handle(request: Request, write: boolean) {
  if (!isSameOriginOpsRequest(request)) return Response.json({ ok: false, message: "OPS 화면에서 요청하세요." }, { status: 403 });
  const { user } = await getOpsCurrentUser();
  if (!user) return Response.json({ ok: false, message: "주문불가 목록을 보려면 운영 계정으로 로그인하세요." }, { status: 401 });
  const owners = (process.env.OPS_OWNER_EMAILS?.trim() || temporaryOpsIdentity().email).toLowerCase().split(/[\s,;]+/);
  if (!user.email || !owners.includes(user.email.toLowerCase())) return Response.json({ ok: false, message: "주문불가 목록 운영 권한이 필요합니다." }, { status: 403 });
  try {
    let result;
    if (write) {
      const input = await request.json().catch(() => null);
      if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ ok: false, message: "변경 내용을 확인하세요." }, { status: 400 });
      result = input.action === "observe" ? await recordObservedSupplier(input, user.id) : await changeSupplierRegistry(input, user.id);
    } else {
      result = await readSupplierRegistry();
    }
    return Response.json({ ok: true, ...result }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return policyErrorResponse(error) ?? Response.json({ ok: false, message: "주문불가 목록 요청에 실패했습니다." }, { status: 503 });
  }
}
export function GET(request: Request) { return handle(request, false); }
export function POST(request: Request) { return handle(request, true); }
