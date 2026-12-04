import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { readReceiptUniverse } from "@/lib/receiptUniverseStore";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function POST(request: Request) {
  if (!isSameOriginOpsRequest(request))
    return new Response(null, { status: 403 });
  try {
    const denied = await receiptOwnerError();
    if (denied) return denied;
    const { draftId, month, attempt } = await request.json();
    return Response.json(
      await readReceiptUniverse(draftId, month, String(attempt), true),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        message:
          error instanceof Error
            ? error.message.split("https:")[0].slice(0, 160)
            : "전수 대조를 다시 확인하세요.",
      },
      { status: 409 },
    );
  }
}
