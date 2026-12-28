import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { mobileWorkCenterConfig } from "@/lib/mobileWorkCenterAuth";
import { temporaryOpsIdentity } from "@/lib/opsLoginBypass";
import { onPartnerSite } from "@/lib/partnerSite";
import { receiveSaurusIdentity } from "@/lib/partnerCatalogAccounts";

export const runtime = "nodejs";

export async function POST(request:Request) {
  if (!onPartnerSite(request) || request.headers.has("origin") ||
      !request.headers.get("content-type")?.startsWith("application/json") ||
      !/^[a-f0-9]{64}$/.test(request.headers.get("x-partner-proof")??"") ||
      Number(request.headers.get("content-length"))>1024) return new Response(null,{status:403});
  try {
    const db=await createSupabaseAdminClient();
    if (!db) throw Error("DATABASE");
    return await receiveSaurusIdentity(db,mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId,request);
  } catch {
    return new Response(null,{status:503});
  }
}
