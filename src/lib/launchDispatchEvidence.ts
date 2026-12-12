import { monthlyDb } from "./monthlyPriceStore";
import { formatDispatchParts, parseDispatchParts } from "./optionFulfillment";
import { ShoplingReadClient, shoplingReadConfigFromEnv } from "./shopling/shoplingReadClient";

type Row=Record<string,unknown>;
const rec=(v:unknown):Row=>v && typeof v==="object" && !Array.isArray(v) ? v as Row : {};
export async function withSavedLaunchDispatch(item:Row,owner:string):Promise<Row> {
  if (!Array.isArray(item.orderOptions) || !item.orderOptions.length) return item;
  const db=await monthlyDb();
  const {data,error}=await db.from("product_launch_options").select("option_id,sale_option,option_payload")
    .eq("owner_id",owner).eq("item_id",String(item.id)).not("option_payload->dispatchParts","is",null);
  if(error || !Array.isArray(data)) throw Error("옵션별 출고 구성 조회 실패");
  const saved=new Map(data.map(r=>[r.option_id,r]));
  const live=new Map<string,Row[]>();
  const orderOptions=[];
  for (const raw of item.orderOptions) {
    const option=rec(raw), row=saved.get(option.id), proof=rec(row?.option_payload);
    if (!row) {orderOptions.push(option);continue;}
    if (option.saleOption!==row.sale_option) throw Error("저장된 출고 구성의 옵션명이 달라졌습니다.");
    const parts=parseDispatchParts(formatDispatchParts(proof.dispatchParts));
    if(option.dispatchParts && formatDispatchParts(option.dispatchParts)!==formatDispatchParts(parts))
      throw Error("출시 원장 간 출고 구성이 다릅니다.");
    const next:Row={...option,dispatchParts:parts};
    if (parts.length===1 && proof.dispatchSource==="operator_warehouse_confirmation" && parts[0].barcode!==option.barcode) {
      const sync=rec(proof.shoplingOptionSync), key=String(sync.goodsKey||"");
      if (!/^\d+$/.test(key) || !sync.optId) throw Error("기존 상품·옵션에서 출고 위치를 재확인하세요.");
      if(!live.has(key)) live.set(key,await new ShoplingReadClient(shoplingReadConfigFromEnv(process.env)).readProductsByIds([key],{verifyProductList:true}));
      const match=live.get(key)!.filter(r=>String(r.goods_key)===key && String(r.optId)===String(sync.optId));
      if(match.length!==1 || String(match[0].model_no).toUpperCase()!==String(item.modelNumber).toUpperCase() ||
         String(match[0].optionName).split(":").at(-1)?.trim()!==row.sale_option || match[0].optPtnOptCd!==parts[0].barcode)
        throw Error("창고에서 확인한 출고 위치와 현재 샵플링 옵션이 다릅니다.");
      const reg=await db.from("option_barcode_registry").select("option_barcode_no").eq("identity_key","B:"+parts[0].barcode)
        .eq("primary_b_code",parts[0].barcode).eq("identity_kind","B_CODE").maybeSingle();
      const number=String(rec(reg.data).option_barcode_no??"");
      if(reg.error || !/^\d{12}$/.test(number)) throw Error("기존 숫자 옵션바코드의 소유 위치를 확인하세요.");
      Object.assign(next,{barcode:parts[0].barcode,optionBarcodeIdentityKey:"B:"+parts[0].barcode,optionBarcodeNo:number});
    }
    if(parts.length===1 && parts[0].barcode===next.barcode) Object.assign(next,{unitsPerOrder:parts[0].quantity});
    orderOptions.push(next);
  }
  return {...item,orderOptions};
}
