import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { monthlyMonth, purchaseRunDraftId } from "@/lib/monthlyPriceCore";
import { serialReceiptStep, manualStockStep, readManualRun, recordManualStage, verifyNextReceiptMarket } from "@/lib/receiptManualStore";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
function failure(e:unknown) {
  return Response.json({message:e instanceof Error ? e.message.split(/https?:\/\//)[0].slice(0,220) : "송신 기록을 확인하세요."},{status:409});
}
export async function GET(request:Request) {
  const p=new URL(request.url).searchParams;
  try {
    const draftId=p.get("draftId");
    if(draftId?.startsWith("receipt-correction:")){
      const denied=await receiptOwnerError();if(denied)return denied;
      const {correctionCanonical}=await import("@/lib/receiptCorrectionExecutionStore");
      return Response.json(await correctionCanonical(draftId,p.get("month"),p.get("minimumProtocol") === "1"),{headers:{"cache-control":"private, no-store"}});
    }
    const state=await readManualRun(p.get("draftId"),p.get("month"));
    if(state.verifiedFlow){const denied=await receiptOwnerError();if(denied)return denied;}
    return Response.json(state,{headers:{"cache-control":"no-store"}});
  }
  catch(e){return failure(e);}
}
export async function POST(request:Request) {
  if (!isSameOriginOpsRequest(request)) return new Response(null,{status:403});
  try {
    const p=await request.json(), id=purchaseRunDraftId(p.draftId), month=monthlyMonth(p.month);
    const state=await readManualRun(id,month);
    if(state.workflowVersion===2){const denied=await receiptOwnerError();if(denied)return denied;}
    if(p.action==="marketCheck")return Response.json(await verifyNextReceiptMarket(id,month));
    if (String(p.action).startsWith("serial")) return Response.json(await serialReceiptStep(id,month,p));
    if (p.action==="stock") {
      if(state.workflowVersion===2 && !state.verifiedFlow)throw Error("먼저 실입고 전수 대조 결과를 확인하세요.");
      return Response.json(await manualStockStep(id,String(p.scope),String(p.barcode)));
    }
    await recordManualStage(id,month,String(p.action),String(p.fingerprint),p.reviewed===true);
    return Response.json({ok:true});
  } catch(e){return failure(e);}
}
