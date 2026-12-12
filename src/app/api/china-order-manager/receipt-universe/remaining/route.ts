import { orderPriorityReport } from "@/lib/receiptOrderPriorityStore";
import type { PickReference } from "@/lib/receiptOrderPriority";
import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { purchaseRunDraftId, monthlyMonth } from "@/lib/monthlyPriceCore";
import { remainingFilters } from "@/lib/receiptUniverseRemaining";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { remainingReport, recordLedgerReconciliation, reconcileSellerEvidence } from "@/lib/receiptUniverseRemainingStore";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function GET(request: Request) {
  const denied = await receiptOwnerError();
  if (denied) return denied;
  const args = new URL(request.url).searchParams;
  const choice = args.get("filter") || "전체";
  const filter = choice === "남은 항목" ? choice : remainingFilters.find(f => f === choice);
  const page = Number(args.get("page") || 0);
  const range = args.get("range") || "waiting";
  const headers = {"Cache-Control":"private, no-store"};
  if (!filter || (range!=="waiting" && range!=="cycle" && range!=="ledger") || !Number.isSafeInteger(page) || page < 0 || page > 100000)
    return Response.json({message:"조회할 범위를 확인하세요."},{status:400,headers});
  try {
    const report = await remainingReport(purchaseRunDraftId(args.get("draftId")),monthlyMonth(args.get("month")),filter,page,range);
    return Response.json(report,{headers});
  } catch(e) {
    const message = e instanceof Error ? e.message.split("https:")[0].slice(0,150) : "대조 기록 조회 실패";
    const refresh = message.startsWith("전체 쇼핑몰 코드를 포함") || message.startsWith("이 차시의 실입고 전체 대조를 먼저");
    return Response.json({message,refresh},{status:refresh ? 428 : 409,headers});
  }
}
export async function POST(request:Request) {
  if(!isSameOriginOpsRequest(request)) return new Response(null,{status:403});
  const denied=await receiptOwnerError();
  if(denied) return denied;
  try {
    const body=await request.json();
    if(body.action==="orderPriority") {
      const picks: PickReference[] = body.picks ?? [];
      if (!Array.isArray(picks) || picks.length>16000 || picks.some(p=>!p || typeof p.key!=="string" || !/^\["\d{1,30}","\d{1,20}","\d{1,20}"\]$/.test(p.key) || !/^B[A-Z]{2}\d+-\d+$/.test(p.barcode))) throw Error("피킹표 형식을 확인하세요.");
      return Response.json(await orderPriorityReport(purchaseRunDraftId(body.draftId),monthlyMonth(body.month),picks),{headers:{"Cache-Control":"private, no-store"}});
    }
    if(body.action==="sellerEvidence") {
      if(body.csv!==undefined && (typeof body.csv!=="string" || body.csv.length>2000000)) throw Error("판매자 자료 CSV 크기를 확인하세요.");
      const result=await reconcileSellerEvidence(purchaseRunDraftId(body.draftId),monthlyMonth(body.month),body.csv);
      return Response.json(result,{headers:{"Cache-Control":"private, no-store"}});
    }
    if(body.action!=="recordLedger") throw Error("대기 원장 대조 요청을 확인하세요.");
    return Response.json(await recordLedgerReconciliation(purchaseRunDraftId(body.draftId),monthlyMonth(body.month)),{headers:{"Cache-Control":"private, no-store"}});
  } catch(error) {
    return Response.json({message:error instanceof Error ? error.message.split("https:")[0].slice(0,150) : "대기 원장 대조 실패"},{status:409});
  }
}
