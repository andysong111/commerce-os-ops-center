import { batchFor, correctionPolicyKey, initialProgress, stages, type Stage } from "./receiptCorrectionExecution.ts";
import type { ReceiptHistory } from "./receiptUniverseRemaining";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { StorefrontObservation } from "./receiptMarketObservation";
import type { RemainingKind } from "./receiptUniverseRemainingFilters";

export type RecoveredLink = {goods_key:string; old_link:string; new_link:string; market_key:string; market_login:string; market_product:string; profile:string; bcodes:string[]; receipt_hash:string};
type Entry = {r:CorrectionRow; kind:RemainingKind; proofSource?:string};
type Handoff = {source:string;reason:string;owner:string;method:string;deadline:string};

export function receiptHandoff(job:ReceiptHistory, submitted:CorrectionRow, current:CorrectionRow, observed?:StorefrontObservation): Handoff | undefined {
  if(!job.id || !job.finished_at || !job.source_event_id || job.result_snapshot.index!==job.input_snapshot.rows.length ||
    !observed || observed.state!=="unavailable" || observed.notPurchasable || submitted.sharedAccountPrice || current.sharedAccountPrice ||
    !/^(마켓 조회 응답 (401|403|429)|마켓 독립 조회 응답 미확인|판매자 자료 필요)$/.test(observed.reason??"") ||
    observed.link.id!==current.link.id || observed.link.key!==current.link.key || observed.link.mall!==current.link.mall ||
    observed.link.code!==current.link.code || observed.link.account!==current.link.account ||
    correctionPolicyKey(submitted)!==correctionPolicyKey({...current,price:submitted.price}) || !current.pack || !current.target || !current.details.length ||
    current.onSale===false || (current.base!==null && current.base!==current.target) ||
    current.details.some(d=>d.units!==current.pack || !d.cost || !d.offer || !d.optionId ||
      (d.current!==null && d.current!==d.offer) || d.available===false || d.offer!==current.target!+(current.options==="해당 없음"?0:d.targetSurcharge??NaN))) return;
  const out=job.result_snapshot.outcomes.find(x=>x.id===current.link.id);
  if(!out?.marketChecked || out.result!=="확인 필요" || out.target!==current.target || out.observed?.state!=="unavailable" ||
    !out.receipts?.length || !out.stages || out.stages.length!==out.receipts.length ||
    new Set(out.stages).size!==out.stages.length || !out.stages.includes("price") ||
    (submitted.parent!=="일치" && !out.stages.includes("parent")) ||
    (!["일치","해당 없음"].includes(submitted.options) && !out.stages.includes("options"))) return;
  for(let i=0;i<out.stages.length;i++){
    const stage=out.stages[i] as Stage, receipt=out.receipts[i];
    if(!stages.includes(stage) || !receipt || !Number.isInteger(receipt.popup) || Number(receipt.popup)<0 ||
       !Number.isInteger(receipt.frame) || Number(receipt.frame)<0 ||
       receipt.token!==batchFor(job.id,submitted,{...initialProgress(),stages:[stage]}).token ||
       receipt.rows.length!==1 || receipt.rows[0].id!==current.link.id || receipt.rows[0].outcome!=="success") return;
  }
  const at=Date.parse(observed.checkedAt);
  if(!Number.isFinite(at) || !Number.isFinite(Date.parse(job.finished_at)) || at<Date.parse(job.finished_at))return;
  return {source:job.source_event_id,reason:observed.reason!,owner:"마켓 계정 담당자 · "+current.link.account,
    method:"계정 판매자센터에서 상품번호 "+current.link.code+"의 옵션·판매가 조회",deadline:new Date(at+7*86400000).toISOString().slice(0,10)};
}

export function recoveredMarketProof(entry:Entry, resolved:Entry | undefined, recovery:RecoveredLink, observed?:StorefrontObservation) {
  const old=entry.r.link, next=resolved?.r.link;
  if(!next || resolved?.kind!=="반영 일치" || old.mall!=="SMALL_00069" || observed?.notPurchasable!==true ||
    observed.link.id!==old.id || observed.link.code!==old.code || observed.link.key!==old.key || observed.link.mall!==old.mall || observed.link.account!==old.account ||
    !/^[a-f0-9]{64}$/.test(recovery.receipt_hash) || recovery.goods_key!==old.key || old.id!==recovery.old_link ||
    next.id!==recovery.new_link || next.id===old.id || next.code===old.code || next.key!==old.key || next.mall!==old.mall ||
    next.account!==old.account || next.code!==recovery.market_product || recovery.market_key!==old.mall || recovery.market_login!==old.account ||
    recovery.profile!==resolved.r.group || !Array.isArray(recovery.bcodes) || !entry.r.codes.length || !entry.r.codes.every(c=>recovery.bcodes.includes(c) && resolved.r.codes.includes(c))) return;
  return "복구 영수증 "+recovery.receipt_hash+" · 현재 상품 "+next.code+" · 연동 "+next.id;
}
