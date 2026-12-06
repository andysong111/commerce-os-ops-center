import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { monthlyMonth, purchaseRunDraftId } from "@/lib/monthlyPriceCore";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { startExceptionScan, readExceptionScan } from "@/lib/receiptExceptionStore";
import { checkWithdrawnListing } from "@/lib/receiptExceptionWithdrawal";

export const maxDuration=120;
export async function POST(request:Request) {
  if(!isSameOriginOpsRequest(request)) return Response.json({message:"OPS 센터에서 실행하세요."},{status:403});
  const denied=await receiptOwnerError();
  if(denied) return denied;
  try {
    const b=await request.json(), draft=purchaseRunDraftId(b.draftId), month=monthlyMonth(b.month);
    switch(b.action) {
      case "start": return Response.json(await startExceptionScan(draft,month));
      case "advance": case "status": return Response.json(await readExceptionScan(draft,month,b.id,b.action==="advance"));
      case "preview": return Response.json(await checkWithdrawnListing(draft,month,b.id,b.key));
      case "withdraw":
        if(b.marketDeleteConfirmed!==true || typeof b.proof!=="string" || !b.ticket) throw Error("마켓 삭제송신 기록을 먼저 확인하세요.");
        return Response.json(await checkWithdrawnListing(draft,month,b.id,b.key,{proof:b.proof,ticket:b.ticket,marketDeleteConfirmed:true}));
      default: return Response.json({message:"예외 처리 동작을 확인하세요."},{status:400});
    }
  } catch(error) {
    const message=error instanceof Error?error.message.split("https:")[0].slice(0,150):"예외 처리 결과 확인 필요";
    return Response.json({message},{status:409});
  }
}
