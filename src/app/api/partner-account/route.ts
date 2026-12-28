import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { mobileWorkCenterConfig } from "@/lib/mobileWorkCenterAuth";
import { temporaryOpsIdentity, isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { allowAccountSite } from "@/lib/partnerSite";
import { accountRequest } from "@/lib/partnerCatalogAccounts";

export const runtime="nodejs";
export async function POST(request:Request) {
  if (!allowAccountSite(request) || !isSameOriginOpsRequest(request) ||
    !request.headers.get("content-type")?.startsWith("application/json") ||
    Number(request.headers.get("content-length"))>4096)
    return Response.json({message:"파트너 전용 로그인 주소를 확인해 주세요."},{status:403});
  try {
    const db=await createSupabaseAdminClient();
    if (!db) throw Error("DATABASE");
    const owner=mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId;
    const data=await request.json().catch(()=>null);
    if (!data || typeof data!=="object") return Response.json({message:"입력을 확인해 주세요."},{status:400});
    return await accountRequest(db,owner,request,data);
  } catch {
    return Response.json({message:"로그인 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요."},{status:503});
  }
}
