import { createSupabaseServerClient } from "./supabase/server";
import { mobileWorkCenterConfig } from "./mobileWorkCenterAuth";
import { temporaryOpsIdentity } from "./opsLoginBypass";

export async function receiptOwnerError() {
  const server = await createSupabaseServerClient();
  const user = (await server?.auth.getUser())?.data.user;
  if (
    user &&
    user.id ===
      (mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId)
  )
    return null;
  return Response.json(
    { message: "입고 전표를 확인할 수 있는 운영자 계정으로 로그인해 주세요." },
    { status: 403 },
  );
}
