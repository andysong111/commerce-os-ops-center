import { monthlyDb } from "./monthlyPriceStore";
import { storeInventoryOperation } from "./inventoryStockControl";
import type { StorefrontObservation } from "./receiptMarketObservation";
import { sellerOfferBatch, sellerOfferChoice, sellerReferenceBatch, type SellerOptionReference, type CyclePriceAcceptance } from "./receiptSellerOffers";

const operation="RECEIPT_SELLER_OFFER_EVIDENCE";
const correlation=(draft:string,month:string)=>"receipt-seller-offers:"+draft+":"+month;
export async function readSellerEvidence(draft:string,month:string,scope:string,audit:string) {
  const db=await monthlyDb();
  const evidence=new Map<string,StorefrontObservation>();
  const history=new Map<string,SellerOptionReference[]>();
  for(let offset=0;;offset+=50) {
    const q=await db.from("commerce_operation_runs").select("source_event_id,input_snapshot")
      .eq("operation_type",operation).eq("correlation_id",correlation(draft,month)).eq("status","SUCCEEDED")
      .eq("input_snapshot->>scope",scope).eq("input_snapshot->>audit",audit).order("source_event_id").range(offset,offset+49);
    if(q.error || !Array.isArray(q.data)) throw Error("저장된 판매자 자료를 읽지 못했습니다.");
    for(const item of q.data) {
      const refs=item.input_snapshot?.refs as SellerOptionReference[]|undefined;
      if(refs) {
        if(sellerReferenceBatch(draft,month,scope,audit,refs)!==item.source_event_id) throw Error("저장된 옵션 구매가 이력 확인 필요");
        for(const ref of refs) {
          const list=history.get(ref.link.id)??[];
          const old=list.findIndex(r=>r.optionId===ref.optionId && r.barcode===ref.barcode);
          if(old<0) list.push(ref);
          else if(list[old].observedAt<ref.observedAt) list[old]=ref;
          history.set(ref.link.id,list);
        }
        continue;
      }
      const offers=item.input_snapshot?.offers as StorefrontObservation[];
      if(!Array.isArray(offers) || sellerOfferBatch(draft,month,scope,audit,offers)!==item.source_event_id) throw Error("판매자 자료의 저장 기록을 확인하세요.");
      for(const o of offers) evidence.set(o.link.id,sellerOfferChoice(evidence.get(o.link.id),o));
    }
    if(q.data.length<50) break;
  }
  return {evidence,history};
}
export async function readCycleAcceptances(month:string) {
  const db=await monthlyDb();
  const out:(CyclePriceAcceptance & {agreedAt:string})[]=[];
  for(let offset=0;;offset+=100) {
    const q=await db.from("commerce_operation_runs").select("input_snapshot,created_at").eq("operation_type","RECEIPT_CYCLE_PRICE_ACCEPTANCE")
      .eq("status","SUCCEEDED").order("created_at").order("id").range(offset,offset+99);
    if(q.error || !Array.isArray(q.data)) throw Error("운영자 가격 결정 기록 조회 실패");
    for(const item of q.data) {
      const a=item.input_snapshot as CyclePriceAcceptance;
      if(a?.decision==="KEEP_THIS_CYCLE" && a.month<=month && a.link?.id) out.push({...a,agreedAt:item.created_at});
    }
    if(q.data.length<100) break;
  }
  return out;
}
export async function saveSellerReferences(draftId:string,month:string,scope:string,audit:string,refs:SellerOptionReference[]) {
  if(!refs.length) return;
  await storeInventoryOperation({operationType:operation,correlationId:correlation(draftId,month),
    sourceEventId:sellerReferenceBatch(draftId,month,scope,audit,refs),snapshot:{draftId,month,scope,audit,refs}});
}
export async function saveSellerOffers(draftId:string,month:string,scope:string,audit:string,offers:StorefrontObservation[]) {
  if(!offers.length) return;
  const sourceEventId=sellerOfferBatch(draftId,month,scope,audit,offers);
  await storeInventoryOperation({operationType:operation,correlationId:correlation(draftId,month),sourceEventId,
    snapshot:{draftId,month,scope,audit,offers}});
}

