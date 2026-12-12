import assert from "node:assert/strict";
import test from "node:test";
import { parseDispatchParts, optionDispatchParts, requireDispatchParts } from "../src/lib/optionFulfillment.ts";
import { approvedDispatchUnits } from "../src/lib/receiptApprovedDispatch.ts";
import { pickFingerprint, listingIdentity } from "../src/lib/receiptPriorityArchive.ts";
import { rankOrderEvidence, snapshotReferences } from "../src/lib/receiptOrderPriority.ts";
import { buildProductLaunchShoplingPayload } from "../src/lib/productLaunchTrackerShopling.ts";

test("출고 구성은 물류 B코드별 양의 정수이며 옵션바코드·최소주문량·과거 가격에 기대어 생성하지 않는다",()=>{
  assert.deepEqual(parseDispatchParts("baa1-1 * 2 + BAA1-2 × 1"),[{barcode:"BAA1-1",quantity:2},{barcode:"BAA1-2",quantity:1}]);
  for (const bad of ["BAA1-1 × 0","123456789012 × 1","BAA1-1 × 0.5","BAA1-1 × 1 + BAA1-1 × 2"]) assert.throws(()=>parseDispatchParts(bad));
  assert.equal(optionDispatchParts({saleOption:"혼합",minimumQuantity:50},"BAA1-1",1),undefined);
  assert.throws(()=>optionDispatchParts({unitsPerOrder:2},"BAA1-1",1));
  assert.deepEqual(optionDispatchParts({setComposition:[{bCode:"BAA1-2",quantity:2},{bCode:"BAA1-1",quantity:1}]},"BAA1-2"),[{barcode:"BAA1-2",quantity:2},{barcode:"BAA1-1",quantity:1}]);
  assert.throws(()=>optionDispatchParts({dispatchParts:[{barcode:"BAA1-2",quantity:1}],setComposition:[{bCode:"BAA1-2",quantity:2}]},"BAA1-2"));
  assert.throws(()=>requireDispatchParts({channels:[{options:[{saleOption:"핑크"}]}]}));
});

test("AAA092 브라운·라이트브라운은 전체 옵션번호·위치·색상이 맞을 때만 확정 수량을 재사용한다",()=>{
  const proof={goods:"116337",options:[{opt:"27080775",label:"브라운",parts:[{barcode:"BBA3-1",quantity:1}]},{opt:"27080777",label:"라이트브라운",parts:[{barcode:"BBA2-3",quantity:1}]}]};
  const hits=proof.options.map(o=>({goodsKey:proof.goods,proof:"option",barcode:o.parts[0].barcode,optionId:o.opt,optionName:"색상: "+o.label}));
  assert.equal(approvedDispatchUnits(hits,proof).size,2);
  assert.equal(approvedDispatchUnits([hits[0],{...hits[1],barcode:"BBA3-1"}],proof).size,0);
  assert.equal(approvedDispatchUnits(hits.slice(1),proof).size,0);
});

test("신규 업로드의 여섯 그룹에 동일한 단품·1+1 출고 근거가 남는다",()=>{
  const item={id:"fixture",barcode:"BAA1-1",modelNumber:"AAA001",productName:"출고표",shoplingCategory:"가정",selfCodeBase:"ABC",
    detailPageAsset:{html:"<p>상품</p>",mainImageUrl:"https://example.invalid/image"},orderOptions:[
    {barcode:"BAA1-1",optionName:"구성",saleOption:"1+1",unitsPerOrder:2,optionBarcodeNo:"000000000001",baseSalePriceKrw:2000}]};
  const result=buildProductLaunchShoplingPayload(item,{},"sample");
  requireDispatchParts(result);
  for(const c of result.channels) assert.deepEqual(c.options[0].dispatchParts,[{barcode:"BAA1-1",quantity:2}]);
});

test("주문·송장·피킹표는 계정과 상품이 같을 때만 집계하고, 주문을 중복해도 가격 송신 권한을 바꾸지 않는다",()=>{
  const row={r:{link:{id:"1",key:"116337",mall:"m",account:"seller",code:"x"},market:"몰",name:"토끼",codes:["BBA3-1"],
    details:[{barcode:"BBA3-1",current:400,cost:460,units:1,offer:900}]},kind:"정책 확인"};
  const order={ord_no:"42",prod_id:"116337",opt_id:"3",mall_key:"m",mall_login_id:"seller",mall_prod_key:"x",ord_status:"발송완료",dlvy_no:"1",mall_ord_cnt:50};
  const picks=snapshotReferences({orderLines:[{orderNo:"42",productId:"116337",optionId:"3",barcode:"BBA3-1",modelNo:"AAA092"}]});
  const [result]=rankOrderEvidence([row],[order,order,{...order,ord_no:"43",mall_login_id:"unrelated"}],picks);
  assert.deepEqual([result.orders,result.shipped,result.pickLines,result.kind,result.risk],[1,1,1,"정책 확인","조회가 원가 미만"]);
  assert.deepEqual(result.barcodes,["BBA3-1"]);
  assert.equal(rankOrderEvidence([row,{...row,r:{...row.r,link:{...row.r.link,id:"2"}}}],[order])[0].orders,0);
  assert.equal(rankOrderEvidence([row],[{...order,opt_id:"4"}],picks)[0].pickLines,0);
  assert.equal(rankOrderEvidence([row],[{...order,ord_status:"취소접수"}],picks)[0].orders,0);
  assert.equal(rankOrderEvidence([row],[order],picks.map(p=>({...p,key:pickFingerprint(p.key)})),pickFingerprint)[0].pickLines,1);
  const regular={...row,r:{...row.r,details:[]}};
  const historical={...regular,r:{...regular.r,link:{...regular.r.link,id:"99",code:"historical"}}};
  assert.equal(rankOrderEvidence([regular,historical],[],[],s=>s,new Set(["99"]))[0].id,"99");
  assert.equal(listingIdentity(row.r.link),'["1","116337","m","seller","x"]');
});
