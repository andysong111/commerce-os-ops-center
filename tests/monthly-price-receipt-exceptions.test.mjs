import test from "node:test";
import assert from "node:assert/strict";
import {withdrawnReceiptGroup,retiredListingIdentity,retiredDeleteXml,checkRetiredDeleteReceipt} from "../src/lib/receiptRetiredListing.ts";
import {inactiveReceiptListing,receiptCatalogHits} from "../src/lib/receiptUniverseCore.ts";
import {scanReceiptExceptions,launchExceptionStatus,exceptionScanId} from "../src/lib/receiptExceptionScan.ts";

const opt={barcode:"BBA7-3",model:"AAA495",canonical:"000000000014",name:"캔압축기",upload:"미시작",registration:"미시작"};
const row={goods_key:"120120",prod_group:"마켓 로켓배송",ptn_goods_cd:"",prod_nm:"회전 연필꽂이",model_no:"AAA284",sale_status:"B",optId:"13",optPtnOptCd:"BBA7-3"};
const range={start:"2026-11-01",end:"2026-11-30"};
test("persisted JSONB key ordering cannot change the exception scan identity across resume",()=>{
  const header={draftId:"cycle",month:"2026-11",account:"account",start:"2000-01-01",day:"2026-12-06",audit:"audit",
    codes:[opt.barcode],options:[opt],indexed:[{barcode:opt.barcode,key:"120120",field:"기존 연결 색인"}]};
  const reordered=Object.fromEntries(Object.entries(header).reverse());
  reordered.options=[Object.fromEntries(Object.entries(opt).reverse())];
  assert.equal(exceptionScanId(header),exceptionScanId(reordered));
  assert.notEqual(exceptionScanId(header),exceptionScanId({...header,audit:"another"}));
});
test("retired retail and Rocket groups are excluded on fresh and pre-upgrade receipt rows, preserving other channels",()=>{
  for(const value of ["실재고 소매3번 (SBF 무료배송도 있음)","마켓 로켓배송"]) {
    assert.ok(inactiveReceiptListing({group:value,parent:"B"}));
    assert.equal(receiptCatalogHits([opt.barcode],[{...row,prod_group:value}])[0].retirement,true);
  }
  for(const group of ["소매1번","실재고 소매2번","쿠팡","로켓배송 가능","소매30번"]) assert.equal(withdrawnReceiptGroup(group),null);
  assert.equal(inactiveReceiptListing({group:"도매3번",parent:"Z"}),true);
  assert.equal(inactiveReceiptListing({group:"도매3번",parent:"B"}),false);
});
test("missing B code is directed to launch work only with one exact launch option, no former linkage and upload not started",()=>{
  assert.equal(launchExceptionStatus([opt],[]),"신규 출시 준비");
  for(const variants of [[],[opt,opt]]) assert.equal(launchExceptionStatus(variants,[]),"출시 원장 식별 확인");
  assert.equal(launchExceptionStatus([{...opt,upload:"완료"}],[]),"등록 이력 확인");
  const found=scanReceiptExceptions([opt],[{...row,optPtnOptCd:"ABC",optBarcode:"000000000014"},
    {...row,goods_key:"120121",prod_group:"도매3번",optPtnOptCd:"BBA7-33",optBarcode:"14",model_no:"AAA495"}],range);
  assert.equal(found.count,2);assert.deepEqual(found.withdrawn.map(p=>p.key),["120120"]);
  assert.deepEqual(found.leads.map(x=>x.field),["숫자 바코드","모델"]);
  assert.equal(launchExceptionStatus([opt],found.leads),"기존 원장 연결 확인");
  assert.deepEqual(scanReceiptExceptions([opt],[{...row,optPtnOptCd:"",ptn_goods_cd:"BBA7-33a",optBarcode:"14"}],range).leads,[]);
});
test("delete changes only the specified Shopling master, binds original receipt, rejects unrelated rows and mutable product identity",()=>{
  const cfg={loginId:"test",companyId:"testco",authKey:"fixture"};
  const product=retiredListingIdentity(row.goods_key,[row]),xml=retiredDeleteXml(cfg,product);
  assert.match(xml,/<goodsInfo><goods_key>120120<\/goods_key><sale_status>Z<\/sale_status><\/goodsInfo>/);
  assert.throws(()=>retiredListingIdentity("120121",[row]));
  assert.throws(()=>retiredListingIdentity("120120",[{...row,prod_group:"도매3번"}]));
  assert.notEqual(product.identity,retiredListingIdentity("120120",[{...row,optId:"27"}]).identity);
  const ack="<rspns><apiProdMdyRst><login_id>test</login_id><company_id>testco</company_id><succs_cnt>1</succs_cnt><fail_cnt>0</fail_cnt><goodsRst><goods_key>120120</goods_key><code>000</code></goodsRst></apiProdMdyRst></rspns>";
  assert.equal(checkRetiredDeleteReceipt(ack,cfg,product).key,"120120");
  for(const bad of [ack.replace("120120","120121"),ack.replace("testco","other"),ack.replace(">000<",">333<")]) assert.throws(()=>checkRetiredDeleteReceipt(bad,cfg,product));
});
