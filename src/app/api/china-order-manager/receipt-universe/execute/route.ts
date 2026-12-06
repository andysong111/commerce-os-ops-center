import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import {
  correctionAction,
  correctionStatus,
  hasCorrectionReceipt,
  sharedRecoveryPlan,
} from "@/lib/receiptCorrectionExecutionStore";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
const headers = { "cache-control": "private, no-store" };
function failure(error: unknown) {
  return Response.json(
    {
      message:
        error instanceof Error
          ? error.message.split(/https?:\/\//)[0].slice(0, 180)
          : "실행 기록 확인 필요",
    },
    { status: 409, headers },
  );
}
export async function GET(request: Request) {
  const denied = await receiptOwnerError();
  if (denied) return denied;
  try {
    const q = new URL(request.url).searchParams;
    const token = q.get("receiptToken");
    if (token !== null) return Response.json({ recorded: await hasCorrectionReceipt(q.get("draftId"), q.get("month"), token) }, { headers });
    const mode = q.get("mode");
    const recovery = mode === "held" || mode === "wholesale4" || mode === "silverMinimum" || mode === "supplier" || mode === "supplierReadback" || mode === "split" || mode === "splitFloor" || mode === "remaining" ? mode : undefined;
    if (mode && !recovery) return Response.json({message:"실행 구분 확인 필요"}, {status:400, headers});
    if (recovery && recovery !== "remaining" && q.get("plan") === "1")
      return Response.json(await sharedRecoveryPlan(q.get("draftId"), q.get("month"), recovery), { headers });
    return Response.json(
      { job: await correctionStatus(q.get("draftId"), q.get("month"), recovery, q.get("auditId") ?? undefined) },
      { headers },
    );
  } catch (error) {
    return failure(error);
  }
}
export async function POST(request: Request) {
  if (!isSameOriginOpsRequest(request))
    return new Response(null, { status: 403 });
  const denied = await receiptOwnerError();
  if (denied) return denied;
  try {
    const b = await request.json();
    if (
      (b?.mode !== undefined && b.mode !== "held" && b.mode !== "wholesale4" && b.mode !== "silverMinimum" && b.mode !== "supplier" && b.mode !== "supplierReadback" && b.mode !== "split" && b.mode !== "splitFloor" && b.mode !== "remaining") ||
      !["start", "inspect", "permit", "receipt", "market", "recheck"].includes(
        b?.action,
      ) ||
      (b.action === "start"
        ? !/^[0-9a-f]{64}$/.test(b.revision) ||
          !Array.isArray(b.ids) ||
          b.ids.length > 20000 ||
          !b.ids.every(
            (id: unknown) => typeof id === "string" && /^\d+$/.test(id),
          )
        : !Number.isSafeInteger(b.version) || b.version < 0)
    )
      throw Error("차시와 실행 기록을 확인하세요.");
    return Response.json({ job: await correctionAction(b) }, { headers });
  } catch (error) {
    return failure(error);
  }
}
