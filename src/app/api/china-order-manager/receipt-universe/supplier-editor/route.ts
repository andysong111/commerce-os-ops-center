import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { localSupplierEdit } from "@/lib/receiptCorrectionExecutionStore";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function POST(request: Request) {
  if (!isSameOriginOpsRequest(request)) return new Response(null, {status:403});
  const denied = await receiptOwnerError();
  if (denied) return denied;
  try {
    const b = await request.json();
    if (!b || !["inspect","claim"].includes(b.action) || typeof b.linkId !== "string" ||
        !/^\d+$/.test(b.linkId) || typeof b.jobId !== "string" || !/^[0-9a-f-]{36}$/.test(b.jobId))
      throw Error("공급사코드 보류 대상을 확인하세요.");
    return Response.json(await localSupplierEdit(b), {headers:{"cache-control":"private, no-store"}});
  } catch (error) {
    return Response.json({message:error instanceof Error ? error.message.split(/https?:\/\//)[0].slice(0,150) : "상품 원장 확인 필요"}, {status:409});
  }
}
