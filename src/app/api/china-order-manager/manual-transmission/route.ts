import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { monthlyMonth, purchaseRunDraftId } from "@/lib/monthlyPriceCore";
import { serialReceiptStep, manualStockStep, readManualRun, recordManualStage } from "@/lib/receiptManualStore";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
function failure(e:unknown) {
  return Response.json({message:e instanceof Error ? e.message.split(/https?:\/\//)[0].slice(0,220) : "송신 기록을 확인하세요."},{status:409});
}
export async function GET(request:Request) {
  const p=new URL(request.url).searchParams;
  try { return Response.json(await readManualRun(p.get("draftId"),p.get("month")),{headers:{"cache-control":"no-store"}}); }
  catch(e){return failure(e);}
}
export async function POST(request:Request) {
  if (!isSameOriginOpsRequest(request)) return new Response(null,{status:403});
  try {
    const p=await request.json(), id=purchaseRunDraftId(p.draftId), month=monthlyMonth(p.month);
    if (String(p.action).startsWith("serial")) return Response.json(await serialReceiptStep(id,month,p));
    if (p.action==="stock") return Response.json(await manualStockStep(id,String(p.scope),String(p.barcode)));
    await recordManualStage(id,month,String(p.action),String(p.fingerprint),p.reviewed===true);
    return Response.json({ok:true});
  } catch(e){return failure(e);}
}
