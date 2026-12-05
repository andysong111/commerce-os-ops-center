import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { monthlyDb } from "@/lib/monthlyPriceStore";
import { collectOptionPriceWarnings, type OptionPriceWarnings } from "@/lib/receiptOptionPriceWarnings";

export const dynamic = "force-dynamic";
export async function GET() {
  const denied = await receiptOwnerError();
  if (denied) return denied;
  const db = await monthlyDb();
  const warnings: OptionPriceWarnings = {};
  for (let offset = 0; ; offset += 25) {
    const query = db.from("commerce_operation_runs")
      .select("id,rows:input_snapshot->rows,outcomes:result_snapshot->outcomes")
      .eq("operation_type", "RECEIPT_POLICY_CORRECTION")
      .order("created_at").range(offset,offset+24);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) return Response.json({message:"마켓 옵션 거절 이력 조회 실패"}, {status:503});
    for (const run of data) {
      if (Array.isArray(run.rows) && Array.isArray(run.outcomes)) collectOptionPriceWarnings(warnings, run.rows, run.outcomes);
    }
    if (data.length < 25) break;
  }
  return Response.json({warnings}, {headers:{"cache-control":"private, no-store"}});
}
