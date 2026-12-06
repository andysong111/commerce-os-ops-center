import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { inspectDomeSplit, prepareDomeSplits } from "@/lib/receiptDomeSplitStore";
import { monthlyMonth, purchaseRunDraftId } from "@/lib/monthlyPriceCore";
import { requireCorrectionTurn } from "@/lib/shoplingCardQueueStore";
import { monthlyDb } from "@/lib/monthlyPriceStore";

export const maxDuration = 120;
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!isSameOriginOpsRequest(request)) return new Response(null, {status:403});
  const denied = await receiptOwnerError();
  if (denied) return denied;
  try {
    const b = await request.json();
    const id = purchaseRunDraftId(b.draftId), month = monthlyMonth(b.month);
    if (!["inspect", "claim"].includes(b.action) || !/^\d+$/.test(b.linkId) ||
        !/^\d{5,9}$/.test(b.expectedKey)) throw Error("원래 분리 대상을 확인하세요.");
    const scope = "receipt-correction:" + id + ":" + month;
    await requireCorrectionTurn(scope, b.ticket);
    const anchors = await prepareDomeSplits(id, month);
    const a = anchors.find(a => a.row.link.id === b.linkId && a.row.link.key === b.expectedKey);
    if (!a || a.row.link.mall !== "SMALL_00069") throw Error("도매꾹 분리 기준에 없는 연동");
    const result = await inspectDomeSplit(a);
    const item = {state:result.state, clone:result.clone, link:a.row.link, group:a.row.group,
      sourceCode:a.sourceCode, cloneCode:a.cloneCode, permitted:false, pending:false};
    if (result.state !== "ready") {
      const db = await monthlyDb();
      // The same Shopling partner code / listing must never be submitted twice, even from another draft.
      const key = result.state === "copy" ? "dome-copy:" + a.cloneCode :
        "dome-map:" + a.row.link.id + ":" + result.clone;
      if (b.action === "claim") {
        if (b.phase !== result.state || b.clone !== result.clone || b.cloneCode !== a.cloneCode)
          throw Error("실행 중 분리 대상이 변경되었습니다.");
        await requireCorrectionTurn(scope, b.ticket);
        const insert = await db.from("commerce_operation_runs").insert({source_event_id:key,
          operation_type:"RECEIPT_DOME_LOCAL_CLAIM",source:"ops-center",correlation_id:scope,
          status:"SUCCEEDED",finished_at:new Date().toISOString(),input_snapshot:{phase:b.phase,link:a.row.link,clone:result.clone,cloneCode:a.cloneCode},result_snapshot:{reserved:true}});
        if (insert.error && insert.error.code !== "23505") throw Error("분리 실행 기록 저장 실패");
        item.permitted = !insert.error;
        item.pending = !!insert.error;
      } else {
        const old = await db.from("commerce_operation_runs").select("id").eq("source_event_id",key).maybeSingle();
        if (old.error) throw Error("기존 실행 기록 조회 실패");
        item.pending = !!old.data;
      }
    }
    return Response.json(item,{headers:{"cache-control":"private, no-store"}});
  } catch (e) {
    return Response.json({message:e instanceof Error ? e.message.split(/https?:\/\//)[0].slice(0,180) : "분리 원장 확인 필요"},
      {status:409,headers:{"cache-control":"no-store"}});
  }
}
