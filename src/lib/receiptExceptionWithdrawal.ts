import { readExceptionScan } from "./receiptExceptionStore";
import { retiredListingIdentity, retiredDeleteXml, checkRetiredDeleteReceipt, withdrawnReceiptGroup } from "./receiptRetiredListing";
import { readReceiptMarkets } from "./receiptUniverseMarkets";
import { shoplingAccountFingerprint } from "./shopling/shoplingBcodeIndex";
import { ShoplingReadClient, shoplingReadConfigFromEnv } from "./shopling/shoplingReadClient";
import { postShoplingXml } from "./shopling/shoplingTlsTransport";
import { requireCorrectionTurn } from "./shoplingCardQueueStore";
import { storeInventoryOperation } from "./inventoryStockControl";
import { manualHash } from "./receiptManualFlow";

type Approval={proof:string;marketDeleteConfirmed:true;ticket:{id?:string;secret?:string}};
export async function checkWithdrawnListing(draftId:string,month:string,id:string,key:string,approval?:Approval) {
  const scan=await readExceptionScan(draftId,month,id,false);
  const listed=scan.withdrawn.find(r=>r.key===key);
  if(!listed || !scan.complete) throw Error("전체 예외 대조에서 확인한 운영 제외 상품만 처리할 수 있습니다.");
  const cfg=shoplingReadConfigFromEnv(process.env),api=new ShoplingReadClient(cfg);
  const read=()=>api.readProductsByIds([key],{verifyProductList:true});
  const rows=await read();
  if(!rows.length) return {key,result:"샵플링 원장 조회 없음"};
  const item=retiredListingIdentity(key,rows);
  if(withdrawnReceiptGroup(item.group)!==listed.group) throw Error("상품 그룹이 변경됐습니다.");
  if(item.state==="Z") return {key,result:"샵플링 원장 삭제 확인"};
  const xml=retiredDeleteXml(cfg,item);
  const links=(await readReceiptMarkets(cfg,[key])).sort((a,b)=>a.id.localeCompare(b.id));
  if(links.some(l=>l.key!==key || !l.account || !l.code)) throw Error("마켓 연결 정보를 확인하세요.");
  const proof=manualHash([id,key,item.identity,item.state,links.map(l=>[l.id,l.mall,l.account,l.code])]);
  if(!approval) return {key,proof,accounts:links.map(l=>l.account+" · "+l.code),result:"마켓 삭제송신 확인 필요"};
  if(approval.marketDeleteConfirmed!==true || approval.proof!==proof) throw Error("삭제 대상이나 연결 정보가 변경됐습니다. 다시 조회하세요.");
  await requireCorrectionTurn("retired-listing:"+key,approval.ticket);
  const correlationId="receipt-withdraw:"+manualHash([shoplingAccountFingerprint(cfg),key]);
  const record=(stage:string,snapshot:unknown)=>storeInventoryOperation({operationType:"RECEIPT_WITHDRAWN_MASTER",correlationId,sourceEventId:correlationId+":"+stage,snapshot});
  const intent=await record("intent",{key,proof,group:item.group,links,marketDeleteConfirmed:true,scan:id});
  if(intent.duplicate) return {key,result:"기존 삭제 요청의 원장 반영 대기"};
  // Preserve the original dispatch intent across timeouts and never repeat an uncertain write.
  const res=await postShoplingXml("https://api.shopling.co.kr/prod/prod_modify_api.phtml?mode=2",xml,{
    headers:{"content-type":"application/xml; charset=utf-8"},timeoutMs:40000});
  if(!res.ok) throw Error("샵플링 원장 삭제 요청의 원래 응답을 확인하세요.");
  const ack=checkRetiredDeleteReceipt(await res.text(),cfg,item);
  await record("receipt",ack);
  const after=await read();
  if(after.some(r=>String(r.goods_key)!==key || r.sale_status!=="Z"))
    return {key,result:"기존 삭제 요청의 원장 반영 대기"};
  await record("readback",{key,state:after.length?"Z":"없음",checkedAt:new Date().toISOString()});
  return {key,result:after.length?"샵플링 원장 삭제 확인":"샵플링 원장 조회 없음"};
}
