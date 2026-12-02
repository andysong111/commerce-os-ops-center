import { resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";
import { parseCardRequest } from "@/lib/shoplingCardQueue";
import { inspectReceiptTurn, updateCardQueue } from "@/lib/shoplingCardQueueStore";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });
  let input;
  const inspect = new URL(request.url).searchParams.get("inspect") === "receipt";
  try { input = parseCardRequest(await request.json()); }
  catch { return Response.json({ message: "잘못된 대기 요청입니다." }, { status: 400 }); }
  try { return Response.json(inspect ? { popup: await inspectReceiptTurn(input) } : await updateCardQueue(input), { headers: { "cache-control": "no-store" } }); }
  catch (error) {
    return Response.json({ message: error instanceof Error ? error.message : "대기열 연결 확인 필요" }, { status: 503 });
  }
}
