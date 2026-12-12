import { listingIdentity, pickFingerprint, type ArchivedPriority } from "./receiptPriorityArchive";
import { monthlyDb } from "./monthlyPriceStore";
import { readSeoIdPages } from "./seoStoragePages";
import { mobileWorkCenterConfig } from "./mobileWorkCenterAuth";
import { temporaryOpsIdentity } from "./opsLoginBypass";
import { formatDispatchParts } from "./optionFulfillment";
import { correctionBasis } from "./receiptCorrectionPreviewStore";
import { remainingPlan } from "./receiptUniverseRemainingStore";
import { needsRemainingReview } from "./receiptUniverseRemainingFilters";
import { rankOrderEvidence, type PickReference } from "./receiptOrderPriority";
import { ShoplingReadClient, shoplingReadConfigFromEnv, splitShoplingDateRange } from "./shopling/shoplingReadClient";

export async function orderPriorityReport(draftId:string,month:string,picks:PickReference[]) {
  const basis = await correctionBasis(draftId,month);
  const assessment = await remainingPlan(draftId,month,basis,"ledger");
  const db=await monthlyDb(), owner=mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId;
  const archive=await db.from("commerce_operation_runs").select("input_snapshot")
    .eq("source_event_id","receipt-priority-scope:"+draftId+":"+month).eq("operation_type","RECEIPT_ORDER_PRIORITY_SCOPE").maybeSingle();
  if(archive.error) throw Error("기존 가격 미확인 범위 조회 실패");
  const current=(archive.data as {input_snapshot:ArchivedPriority}|null)?.input_snapshot;
  const identities=new Set(current?.identities), priceWatch=new Set(current?.priceWatch);
  const entries = assessment.plan.entries.filter(e=>needsRemainingReview(e.kind) && (!current || identities.has(listingIdentity(e.r.link))));
  const day = 86400000;
  const kstDay = (t:number)=>new Date(t+9*3600000).toISOString().slice(0,10);
  const now=Date.now(), start=kstDay(now-29*day), end=kstDay(now);
  const client=new ShoplingReadClient(shoplingReadConfigFromEnv(process.env));
  const orders=entries.length ? await client.readRanges("orders",splitShoplingDateRange(start,end,5),{fulfillment:true}) : [];
  const picked=[...(current?.picks??[]).map(p=>({...p,model:""})),...picks.map(p=>({...p,key:pickFingerprint(p.key)}))];
  const ranked=rankOrderEvidence(entries,orders,picked,pickFingerprint).map(r=>({...r,risk:r.risk || (priceWatch.has(r.id)?"이전 옵션가 정책가 미만":"")}));
  const priorityKeys=[...new Set(ranked.filter(r=>r.orders || r.risk).map(r=>r.goods))];
  const saved=await readSeoIdPages(priorityKeys, keys=>db.from("product_launch_options")
    .select("item_id,sale_option,sync:option_payload->shoplingOptionSync,parts:option_payload->dispatchParts")
    .eq("owner_id",owner).in("option_payload->shoplingOptionSync->>goodsKey",keys),"option_id");
  const cards=await readSeoIdPages([...new Set(saved.map(r=>String(r.item_id)))],keys=>db.from("product_launch_items")
    .select("item_id,model_number,image:item_payload->detailPageAsset->>mainImageUrl").eq("owner_id",owner).in("item_id",keys),"item_id");
  const rows=ranked.map(r=>{
    const matches=saved.filter(s=>(s.sync as {goodsKey?:string})?.goodsKey===r.goods);
    const cardIds=[...new Set(matches.map(m=>m.item_id))];
    const card=cardIds.length===1 ? cards.find(c=>c.item_id===cardIds[0]) : undefined;
    return {...r,model:String(card?.model_number??""),item:String(card?.item_id??""),
      photo:typeof card?.image==="string" && /^https:\/\//i.test(card.image) ? card.image : "",
      confirmed:matches.filter(m=>Array.isArray(m.parts) && m.parts.length>0).map(m=>String(m.sale_option)+" "+formatDispatchParts(m.parts))};
  });
  return {start,end,asOf:new Date(now).toISOString(),rows,ready:ranked.filter(r=>r.kind==="확정 변경").length,
    recent:rows.filter(r=>r.orders>0).length,risk:rows.filter(r=>r.risk).length};
}
