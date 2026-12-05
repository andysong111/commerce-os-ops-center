import test from "node:test";
import assert from "node:assert/strict";
import { isSilverMinimumReceipt, isSilverMinimumRow } from "../src/lib/receiptSilverMinimum.ts";
import { collectOptionPriceWarnings } from "../src/lib/receiptOptionPriceWarnings.ts";
test("November silver cloth only uses its original 50 x 80 price refusal and approved Shopling account",()=>{
  const link={id:"3346725",key:"116552",mall:"SMALL_00069",account:"everysale999",code:"47924506"};
  const row={link,options:"해당 없음",group:"도매3",target:80,pack:1,codes:["BCA4-1"],details:[{barcode:"BCA4-1",offer:80,units:1,cost:35}]};
  const failure={id:link.id,outcome:"failure",reason:"[999] 상품 수정 실패(1) : 최소판매금액은 5,000원 이상이어야 합니다(현재 : 4,000원 = 50개 X 80원)"};
  const refused={...link,market:"도매꾹",result:"마켓 거절",stages:["price"],receipts:[{rows:[failure]}]};
  assert.ok(isSilverMinimumRow(row));assert.ok(isSilverMinimumReceipt(refused));
  for(const patch of [{options:"수정 필요"},{target:90},{group:"도매5"},{link:{...link,code:"1"}},{codes:["다른상품"]}])assert.equal(isSilverMinimumRow({...row,...patch}),false);
  for(const patch of [{stages:["options"]},{account:"sns@276588"},{receipts:[{rows:[{...failure,id:"1"}]}]}])assert.equal(isSilverMinimumReceipt({...refused,...patch}),false);
});
test("draft option warnings follow the failed listing's option price receipt only",()=>{
  const link={id:"3377209",key:"121080",account:"andy8010"}, row={link,market:"도매꾹",codes:["BCE5-1","BCE6-1"]};
  const f={id:link.id,outcome:"failure",reason:"[999] 상품 수정 실패(1) : 도매시장 주문옵션의 추가금액이 허용구간을 넘습니다"};
  const o={...link,market:"도매꾹",result:"마켓 거절",receipts:[{rows:[f]}]};
  assert.deepEqual(collectOptionPriceWarnings({},[row],[o,o]),{"BCE5-1":["도매꾹"],"BCE6-1":["도매꾹"]});
  assert.deepEqual(collectOptionPriceWarnings({},[row],[{...o,account:"different"},{...o,receipts:[{rows:[{...f,id:"2"}]}]},{...o,receipts:[{rows:[{...f,outcome:"success"}]}]}]),{});
});
