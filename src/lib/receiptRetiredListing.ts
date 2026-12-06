import { manualHash } from "./receiptManualFlow.ts";
import { parseSimpleXml } from "./shopling/simpleXml.ts";
import type { ShoplingReadConfig } from "./shopling/shoplingReadClient";

import { withdrawnReceiptGroup } from "./receiptMarketUsage.ts";
export { withdrawnReceiptGroup };

export function retiredListingIdentity(key:string, rows: Record<string,unknown>[]) {
  if (!/^\d{1,14}$/.test(key) || !rows.length || rows.some(p=>String(p.goods_key)!==key))
    throw Error("원장의 상품번호를 확인할 수 없습니다.");
  const first=rows[0], group=String(first.prod_group??""), partner=String(first.ptn_goods_cd??"");
  if (!withdrawnReceiptGroup(group) || rows.some(p=>p.prod_group!==first.prod_group ||
      String(p.ptn_goods_cd??"")!==partner || p.sale_status!==first.sale_status || p.model_no!==first.model_no))
    throw Error("운영 제외 그룹 또는 상품 식별 정보가 일치하지 않습니다.");
  const identity=manualHash([key,group,partner,first.model_no??"",first.prod_nm??"",
    rows.map(p=>[p.optId??"",p.optBarcode??"",p.optPtnOptCd??"",p.optionName??""]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
  return {key,group,partner,name:String(first.prod_nm??""),state:String(first.sale_status??""),identity};
}

export function retiredDeleteXml(cfg: ShoplingReadConfig, item:ReturnType<typeof retiredListingIdentity>) {
  if (!/^\d{1,14}$/.test(item.key) || !withdrawnReceiptGroup(item.group) || !["A","B","C","D","E"].includes(item.state))
    throw Error("삭제할 샵플링 원장 상태를 확인하세요.");
  const cdata=(s:string)=>"<![CDATA["+s.replaceAll("]]>","]]]]><![CDATA[>")+"]]>";
  return '<?xml version="1.0" encoding="UTF-8"?><reqst><apiProdMdy><login_id>'+cdata(cfg.loginId)+
    '</login_id><company_id>'+cdata(cfg.companyId)+'</company_id><api_auth_key>'+cdata(cfg.authKey)+
    '</api_auth_key><goodsInfo><goods_key>'+item.key+'</goods_key>'+
    (item.partner ? '<ptn_goods_cd>'+cdata(item.partner)+'</ptn_goods_cd>' : '')+
    '<sale_status>Z</sale_status></goodsInfo></apiProdMdy></reqst>';
}

export function checkRetiredDeleteReceipt(xml:string,cfg:ShoplingReadConfig,item:ReturnType<typeof retiredListingIdentity>) {
  const response=parseSimpleXml(xml).rspns as {apiProdMdyRst?:{login_id:string;company_id:string;succs_cnt:string;fail_cnt:string;goodsRst?:{goods_key:string;ptn_goods_cd?:string;code:string;msg?:string}}};
  const ack=response?.apiProdMdyRst, row=ack?.goodsRst;
  if (!row || Array.isArray(row) || ack?.login_id!==cfg.loginId || ack?.company_id!==cfg.companyId ||
      String(row.goods_key)!==item.key || String(row.ptn_goods_cd??"")!==item.partner ||
      row.code!=="000" || String(ack.succs_cnt)!=="1" || String(ack.fail_cnt)!=="0")
    throw Error("샵플링 원장 삭제 영수증 확인 필요");
  return {key:item.key,code:row.code};
}
