import assert from "node:assert/strict";
import test from "node:test";
import { receiptPriceCoverage } from "../src/lib/receiptPriceCoverage.ts";
import { buildProductLaunchShoplingPayload } from "../src/lib/productLaunchTrackerShopling.ts";
import { buildLegacySeoShoplingPayload } from "../src/lib/legacySeoShoplingPayload.ts";
import { internalPriceGroupTarget } from "../src/lib/internalChinaPriceGroupPolicy.ts";

const code = "BGG1-1";
const item = { id: "test", modelNumber: "AAA316", productName: "계란펀칭기", shoplingCategory: "주방", selfCodeBase: "TEST",
  detailPageAsset: {html: "<p>상품</p>", mainImageUrl: "https://example.invalid/image"},
  orderOptions: [{ barcode: code, optionName: "색상", saleOption: "흰색", optionBarcodeNo: "123456789001", baseSalePriceKrw: 590, legacySeoWholesale1AdditionalAmountKrw: 2000 },
    { barcode: "BBB2-1", optionName: "색상", saleOption: "검정", optionBarcodeNo: "123456789002", baseSalePriceKrw: 1000 }] };

test("계란펀칭기 신규 등록 시 개당 360원에 묶음 수량과 여섯 마켓그룹 정책을 적용한다", () => {
  const physical = new Map([[code, { barcode: code, draftId: "test", receiptId: "test", unitCostKrw: 291, unitsPerOrder: 2 }]]);
  const fixed = new Map([[code, { unitCostKrw: 360, unitsPerOrder: 2 }]]);
  const ordinary = buildProductLaunchShoplingPayload(item, {}, "fixture", physical);
  for (const payload of [buildProductLaunchShoplingPayload(item, {}, "fixture", physical, fixed),
    buildLegacySeoShoplingPayload(item, {}, "fixture", fixed)]) {
    assert.equal(payload.channels.length, 6);
    for (const [index, channel] of payload.channels.entries()) {
      const target = internalPriceGroupTarget({ latestCostKrw: 360, unitsPerOrder: 2, productGroup: channel.label });
      assert.equal(channel.options[0].finalSalePriceKrw, target);
      assert.equal(channel.salePrice + channel.options[0].additionalAmountKrw, target);
      assert.equal(channel.options[1].finalSalePriceKrw, ordinary.channels[index].options[1].finalSalePriceKrw);
    }
  }
  assert.equal(physical.get(code).unitCostKrw, 291);
});

test("고정 B코드는 해당 차시 판매중·옵션 접수와 모든 상품 연결이 있어야 완료된다", () => {
  const listing = { goodsKey: "123", state: "HELD", candidate: {options: [{barcode: code}, {barcode: "BBB2-1"}]}, fixedPriceCodes: [code], transmission: null };
  const row = { barcode: code, state: "ACCEPTED", expectedGoodsKeys: ["123"] };
  const result = (r, items) => receiptPriceCoverage([r], items)[0];
  assert.match(result(row, [listing]).message, /기존 판매가 유지/);
  assert.equal(result(row, [listing]).complete, true);
  assert.equal(result({...row, state: "PENDING"}, [listing]).complete, false);
  assert.equal(result({...row, expectedGoodsKeys: ["123", "456"]}, [listing]).complete, false);
  assert.equal(result({...row, barcode: "BBB2-1"}, [listing]).complete, false);
});
