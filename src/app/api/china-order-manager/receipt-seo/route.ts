import { recordReceiptRoundMembership } from "@/lib/receiptSeoEnrollment";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { requireSeoTitleLedgerContext } from "@/lib/seoTitleLedgerServer";
import { purchaseRunDraftId } from "@/lib/monthlyPriceCore";
import { confirmWarehouseOptions, readReceiptSeoReport } from "@/lib/receiptSeoStore";

export const dynamic = "force-dynamic";
export const maxDuration = 90;
export async function POST(request:Request) {
  if (!isSameOriginOpsRequest(request)) return Response.json({ok:false},{status:403});
  const auth=await requireSeoTitleLedgerContext(request);
  if(!auth.ok)return auth.response;
  try {
    const body=await request.json();
    if(body.action==="confirmWarehouseOptions" && typeof body.itemId==="string" && typeof body.revision==="string") {
      await confirmWarehouseOptions(auth.value,purchaseRunDraftId(body.draftId),body.itemId,body.revision);
      return Response.json({ok:true});
    }
    if(body.action!=="enroll" || (body.after && !/^\d+$/.test(body.after))) throw Error("물갈이 연결 요청을 확인하세요.");
    const draftId=purchaseRunDraftId(body.draftId);
    const report=await readReceiptSeoReport(auth.value,draftId);
    const result=await recordReceiptRoundMembership(auth.value.identity.userId,draftId,report.rows,body.after || "");
    return Response.json({ok:true,...result});
  } catch(e) { return Response.json({ok:false,message:e instanceof Error?e.message:"물갈이 연결 확인 필요"},{status:409}); }
}

export async function GET(request: Request) {
  const auth = await requireSeoTitleLedgerContext(request);
  if (!auth.ok) return auth.response;
  try {
    const draftId = purchaseRunDraftId(
      new URL(request.url).searchParams.get("draftId"),
    );
    const report = await readReceiptSeoReport(auth.value, draftId);
    return Response.json(
      { ok: true, rows: report.rows },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        ok: false,
        message: error instanceof Error ? error.message : "입고 SEO 확인 필요",
      },
      { status: 409 },
    );
  }
}
