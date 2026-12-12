import { readCorrectionJob, runCorrection, type PreviewProof } from "./receiptCorrectionRunner";
import { advanceReceiptSeo, enrollReceiptSeo, fetchReceiptSeo, hasReceiptSeoIntent } from "./receiptSeoClient";
import type { ReceiptSeoResult } from "./receiptSeoPortfolio";

type Review = PreviewProof & { active:boolean; activeAudit?:string; auditId:string };
type LegacyIntent = {proof:PreviewProof & {auditId:string};phase:"correction"|"seo"};
type Intent = (LegacyIntent | {draftId:string;month:string;phase:"seo"}) & {runIds:string[];terminalRunIds?:string[];enrollmentPendingSince?:number};
const key=(id:string)=>"commerceOs.receiptCycle.v1."+id;
export const hasReceiptCycleIntent=(id:string)=>!!localStorage.getItem(key(id));
async function requireCompletedReceipt(draftId:string,month:string) {
  const query=new URLSearchParams({draftId,month});
  const response=await fetch("/api/china-order-manager/manual-transmission?"+query,{cache:"no-store"});
  if(!response.ok) throw Error("6단계 완료 기록을 조회할 수 없습니다. 결과를 새로고침하세요.");
  const result=await response.json();
  if(result.done!==true || !result.scope || !Array.isArray(result.codes) || !result.codes.length)
    throw Error("6단계 판매중·옵션·가격 대조를 완료한 뒤 등록하세요.");
}
export async function receiptCycleReview(draftId:string,month:string):Promise<Review> {
  const q=new URLSearchParams({draftId,month,range:"cycle",page:"0",filter:"확정 변경"});
  const response=await fetch("/api/china-order-manager/receipt-universe/remaining?"+q,{cache:"no-store"});
  const value=await response.json();
  if(!response.ok || value.draftId!==draftId || value.month!==month || !value.auditId || !Array.isArray(value.ids)) throw Error(value.message || "실입고 전체 대조를 먼저 확인하세요.");
  return value;
}
export async function advanceReceiptCycle(draftId:string,month:string,rows:ReceiptSeoResult[],start:boolean,active:()=>boolean,notice:(s:string)=>void) {
  const run=async()=>{
    if(!active())return;
    const saved=localStorage.getItem(key(draftId));
    let intent:Intent;
    if(!saved){
      if(!start)return;
      await requireCompletedReceipt(draftId,month);
      if(!active())return;
      const runIds=[...new Set(rows.filter(r=>r.draftId===draftId && (["NEW","READY","RESUME","ACTIVE"].includes(r.state) || r.groups?.some(g=>g.sent&&!g.enrolled))).map(r=>r.runId))];
      if(!runIds.length){notice("현재 등록하거나 물갈이에 편입할 입고 상품이 없습니다.");return;}
      intent={draftId,month,runIds,phase:"seo"};
      localStorage.setItem(key(draftId),JSON.stringify(intent));
    }else intent=JSON.parse(saved);
    const scope="proof" in intent ? intent.proof : intent;
    if(scope.draftId!==draftId || scope.month!==month || !Array.isArray(intent.runIds))throw Error("저장된 차시 범위가 다릅니다.");
    if(intent.phase==="correction"){
      if(intent.proof.ids.length){
        const ctx={draftId,month,mode:"remaining" as const,auditId:intent.proof.auditId};
        await runCorrection(ctx,{active,notice,proof:async()=>{
          const fresh=await receiptCycleReview(draftId,month);
          if(fresh.auditId!==intent.proof.auditId || fresh.revision!==intent.proof.revision ||
            JSON.stringify([...fresh.ids].sort())!==JSON.stringify([...intent.proof.ids].sort()))throw Error("확정 수정 목록이 바뀌었습니다. 현재 대조표를 확인하세요.");
          return intent.proof;
        },progress:j=>notice("확정 수정 "+j.index+"/"+j.total+"건")});
        if(!active() || !(await readCorrectionJob(ctx))?.done)return;
      }
      localStorage.removeItem(key(draftId));
      notice("기존 수정 작업을 확인했습니다. 6단계 완료 후 7단계 등록 버튼을 누르세요.");
      return;
    }
    if(!active())return;
    let current=(await fetchReceiptSeo(draftId)).filter(r=>intent.runIds.includes(r.runId));
    if(current.some(r=>r.groups?.some(g=>g.sent&&!g.enrolled))){
      const waiting=await enrollReceiptSeo(draftId);
      if(!active())return;
      current=(await fetchReceiptSeo(draftId)).filter(r=>intent.runIds.includes(r.runId));
      if(waiting)notice("등록된 마켓 상품번호 확인 대기 "+waiting+"그룹");
    }
    const dispatchable = current.filter(r => !intent.terminalRunIds?.includes(r.runId));
    const actionable=dispatchable.some(r=>["NEW","READY","RESUME","ACTIVE"].includes(r.state));
    const continuing=hasReceiptSeoIntent(draftId);
    if(active() && (actionable || continuing))notice(await advanceReceiptSeo(draftId,dispatchable,true,ids=>{
      intent.terminalRunIds=[...new Set([...(intent.terminalRunIds??[]),...ids])];
      localStorage.setItem(key(draftId),JSON.stringify(intent));
    }));
    if (!active() || hasReceiptSeoIntent(draftId)) return;
    const refreshed = (await fetchReceiptSeo(draftId)).filter(r=>intent.runIds.includes(r.runId));
    if (refreshed.some(r=>r.groups?.some(g=>g.sent && !g.enrolled))) {
      intent.enrollmentPendingSince ??= Date.now();
      localStorage.setItem(key(draftId),JSON.stringify(intent));
      if(Date.now()-intent.enrollmentPendingSince>=10*60*1000 && !refreshed.some(r=>!intent.terminalRunIds?.includes(r.runId) && ["NEW","READY","ACTIVE","RESUME"].includes(r.state))) {
        localStorage.removeItem(key(draftId));
        notice("마켓 상품번호 확인 대기로 기록했습니다. 다음 실행에서 기존 접수부터 확인합니다.");
        return;
      }
      notice("등록된 마켓 상품번호와 물갈이 편입 결과 확인 중");
      return;
    }
    if(active() && !refreshed.some(r=>r.state==="ACTIVE" && !intent.terminalRunIds?.includes(r.runId))){
      localStorage.removeItem(key(draftId));
      if(!actionable && !continuing)notice("실행 가능한 작업을 마쳤습니다. 차시별 보류·물갈이 결과를 확인하세요.");
    }
  };
  if(!navigator.locks)throw Error("다중 창 중복 실행을 차단할 수 있는 업무용 Chrome에서 실행하세요.");
  return navigator.locks.request(key(draftId),{ifAvailable:true},lock=>lock?run():Promise.resolve());
}
