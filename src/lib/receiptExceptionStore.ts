import { monthlyDb } from "./monthlyPriceStore";
import { readReceiptCorrectionScope } from "./receiptUniverseCorrectionStore";
import { storeInventoryOperation } from "./inventoryStockControl";

import { temporaryOpsIdentity } from "./opsLoginBypass";
import { mobileWorkCenterConfig } from "./mobileWorkCenterAuth";
import { ShoplingReadClient, shoplingReadConfigFromEnv, splitShoplingDateRange } from "./shopling/shoplingReadClient";
import { shoplingAccountFingerprint } from "./shopling/shoplingBcodeIndex";
import { exceptionScanId, launchExceptionStatus, scanReceiptExceptions, type ExceptionHeader as Header, type ExceptionLead, type LaunchOption, type ScanPart } from "./receiptExceptionScan";

const type="RECEIPT_EXCEPTION_SCAN";

const blank=(barcode:string):LaunchOption=>({barcode,canonical:"",model:"",name:"",item:"",next:"",detail:"",upload:"",registration:""});
const stamp=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Seoul"}).format(new Date());
const save=(id:string,suffix:string,snapshot:unknown)=>storeInventoryOperation({operationType:type,sourceEventId:id+":"+suffix,correlationId:id,snapshot});

async function launchIdentities(codes:string[],account:string) {
  const db=await monthlyDb(),owner=mobileWorkCenterConfig()?.ownerId??temporaryOpsIdentity().userId;
  const options:LaunchOption[]=[],indexed:ExceptionLead[]=[];
  for(let i=0;i<codes.length;i+=40) {
    const batch=codes.slice(i,i+40);
    const items=await db.from("product_launch_options").select("item_id,option_id,barcode,option_barcode_no")
      .eq("owner_id",owner).in("barcode",batch).limit(1000);
    if(items.error || !Array.isArray(items.data) || items.data.length>=1000) throw Error("출시 옵션 조회 범위를 확인하세요.");
    const ids=[...new Set(items.data.map(o=>o.item_id))];
    if(ids.length) {
      const parents=await db.from("product_launch_items").select("item_id,model_number,product_name,next_stage,detail_page_status,shopling_upload_status,market_registration_status")
        .eq("owner_id",owner).is("archived_at",null).in("item_id",ids);
      if(parents.error || !Array.isArray(parents.data)) throw Error("출시 상품 원장 조회 실패");
      for(const opt of items.data) {
        const p=parents.data.find(p=>p.item_id===opt.item_id);
        if(p) options.push({barcode:opt.barcode,canonical:String(opt.option_barcode_no??""),model:p.model_number??"",name:p.product_name??"",
          item:p.item_id,next:p.next_stage??"",detail:p.detail_page_status??"",upload:p.shopling_upload_status??"",registration:p.market_registration_status??""});
      }
    }
    for(let from=0;;from+=400) {
      const idx=await db.from("shopling_bcode_option_index").select("barcode,goods_key,option_id")
        .eq("account_fingerprint",account).in("barcode",batch).order("barcode").order("goods_key").order("option_id").range(from,from+399);
      if(idx.error || !Array.isArray(idx.data)) throw Error("기존 옵션 연결 색인 조회 실패");
      for(const row of idx.data) indexed.push({barcode:row.barcode,key:row.goods_key,field:"기존 연결 색인"});
      if(idx.data.length<400) break;
    }
  }
  return {options:options.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),indexed:indexed.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))};
}
export async function startExceptionScan(draftId:string,month:string) {
  const s=await readReceiptCorrectionScope(draftId,month);
  if(!s.allMarkets) throw Error("먼저 전체 마켓 대조를 완료하세요.");
  const codes=[...new Set(s.unlinkedCodes)].sort(),account=shoplingAccountFingerprint(shoplingReadConfigFromEnv(process.env));
  const configured=process.env.SHOPLING_BCODE_CATALOG_START_DATE||"2000-01-01";
  const h:Header={draftId,month,account,day:stamp(),start:configured<"2000-01-01"?configured:"2000-01-01",audit:s.auditId,codes,...await launchIdentities(codes,account)};
  const id=exceptionScanId(h);
  await save(id,"header",h);
  return readExceptionScan(draftId,month,id,false);
}
export async function readExceptionScan(draftId:string,month:string,id:string,advance:boolean) {
  if(!/^receipt-exceptions:[a-f0-9]{64}$/.test(id)) throw Error("예외 대조 실행번호 확인 필요");
  const db=await monthlyDb(),cfg=shoplingReadConfigFromEnv(process.env);
  const saved=await db.from("commerce_operation_runs").select("source_event_id,input_snapshot")
    .eq("operation_type",type).eq("correlation_id",id).eq("status","SUCCEEDED").order("source_event_id").limit(1000);
  if(saved.error || !Array.isArray(saved.data) || saved.data.length>=1000) throw Error("예외 대조 기록을 읽을 수 없습니다.");
  const h=saved.data.find(r=>r.source_event_id===id+":header")?.input_snapshot as Header|undefined;
  if(!h || exceptionScanId(h)!==id || h.draftId!==draftId || h.month!==month || h.account!==shoplingAccountFingerprint(cfg))
    throw Error("선택한 차시와 예외 대조 기록이 다릅니다.");
  const ranges=splitShoplingDateRange(h.start,h.day,85);
  const parts=new Map<string,ScanPart>();
  for(const r of saved.data) if(r.source_event_id!==id+":header") {
    for(const p of r.input_snapshot as ScanPart[]) parts.set(p.start,p);
  }
  if(advance) {
    const index=ranges.findIndex(r=>parts.get(r.start)?.end!==r.end);
    if(index>=0) {
      const api=new ShoplingReadClient(cfg),chunk:ScanPart[]=[];
      const options=[...h.options,...h.codes.filter(b=>!h.options.some(o=>o.barcode===b)).map(blank)];
      const started=Date.now();
      for(const r of ranges.slice(index,index+8)) {
        const rows=await api.read("products",r,{verifyProductList:true,productSearchType:"등록일"});
        chunk.push(scanReceiptExceptions(options,rows,r));
        if(Date.now()-started>18000) break;
      }
      const stored=await save(id,chunk[0].start,chunk);
      if(stored.duplicate) return readExceptionScan(draftId,month,id,false);
      for(const p of chunk) parts.set(p.start,p);
    }
  }
  const done=ranges.filter(r=>parts.get(r.start)?.end===r.end).length,complete=done===ranges.length;
  const values=[...parts.values()],leads=[...h.indexed,...values.flatMap(p=>p.leads)];
  const withdrawn=complete?[...new Map(values.flatMap(p=>p.withdrawn).map(p=>[p.key,p])).values()].sort((a,b)=>a.key.localeCompare(b.key)):[];
  return {id,day:h.day,done,total:ranges.length,complete,goods:values.reduce((n,p)=>n+p.count,0),withdrawn,
    unlinked:complete?h.codes.map(barcode=>{
      const options=h.options.filter(o=>o.barcode===barcode), matches=leads.filter(l=>l.barcode===barcode);
      return {barcode,item:options.length===1?options[0].item:null,name:options[0]?.name,model:options[0]?.model,next:options[0]?.next,status:launchExceptionStatus(options,matches),
        leads:[...new Set(matches.map(m=>m.key+" ("+m.field+")"))]};
    }):[]};
}
