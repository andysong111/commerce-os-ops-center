import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { splitDashboard } from "@/lib/receiptDomeSplitStore";
export const maxDuration = 120;
export const dynamic = "force-dynamic";
async function result(request: Request, create: boolean) {
  if (create && !isSameOriginOpsRequest(request))
    return new Response(null, { status: 403 });
  const denied = await receiptOwnerError();
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  try {
    return Response.json(
      { items: await splitDashboard(q.get("draftId"), q.get("month"), create) },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (e) {
    return Response.json(
      {
        message:
          e instanceof Error
            ? e.message.split(/https?:\/\//)[0].slice(0, 180)
            : "분리 원장 확인 필요",
      },
      { status: 409, headers: { "cache-control": "no-store" } },
    );
  }
}
export const GET = (request: Request) => result(request, false);
export const POST = (request: Request) => result(request, true);
