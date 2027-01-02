import assert from "node:assert/strict";
import test from "node:test";

import {
  buildProductLaunchShoplingPayload,
  resolveProductLaunchBasePurchasePriceKrw,
  roundUpShoplingPriceKrw,
  SHOPLING_PRICE_ROUND_UP_UNIT_KRW,
} from "../src/lib/productLaunchTrackerShopling.ts";

function item() {
  return {
    id: "launch-rounding-test",
    modelNumber: "AAA999",
    productName: "가격 올림 테스트",
    shoplingCategory: "생활>잡화",
    selfCodeBase: "PLROUNDTEST",
    barcode: "BTEST-1",
    orderOptions: [
      {
        optionName: "옵션",
        saleOption: "단품",
        barcode: "BTEST-1",
        optionBarcodeNo: "OB000000000999",
        baseSalePriceKrw: 1050,
        unitCostKrw: 577,
      },
    ],
    detailPageAsset: {
      html: "<p>상세</p>",
      mainImageUrl: "https://example.com/main.jpg",
      additionalImageUrls: [],
    },
  };
}

test("샵플링 가격은 일의자리에서 올림해 10원 단위가 된다", () => {
  assert.equal(SHOPLING_PRICE_ROUND_UP_UNIT_KRW, 10);
  assert.equal(roundUpShoplingPriceKrw(1155), 1160);
  assert.equal(roundUpShoplingPriceKrw(1208), 1210);
  assert.equal(roundUpShoplingPriceKrw(577), 580);
  assert.equal(roundUpShoplingPriceKrw(1732.5), 1740);
  assert.equal(roundUpShoplingPriceKrw(1740), 1740);
});

test("각 기준상품의 기본 공통 원가는 기준 판매가÷2를 10원 단위 올림한다", () => {
  assert.equal(resolveProductLaunchBasePurchasePriceKrw(1160), 580);
  assert.equal(resolveProductLaunchBasePurchasePriceKrw(1210), 610);
  assert.equal(resolveProductLaunchBasePurchasePriceKrw(1470), 740);
});

test("기존 배수로 접수한 상품등록 payload는 채널별 기준 판매가의 절반을 기준 원가로 등록한다", () => {
  const payload = buildProductLaunchShoplingPayload(
    item(),
    {
      channelMultipliers: {
        wholesale1: 1.1,
        wholesale2: 1.15,
        wholesale3: 1,
        wholesale4: 1.3,
        retail1: 1.3,
        retail2: 1.4,
      },
      listPriceMultiplier: 1.5,
    },
    "rounding-test",
    undefined, undefined, "existing", // Reproduce a previously issued upload at its saved ratios.
  );

  const wholesale1 = payload.channels.find((channel) => channel.key === "wholesale1");
  const wholesale2 = payload.channels.find((channel) => channel.key === "wholesale2");
  const retail2 = payload.channels.find((channel) => channel.key === "retail2");

  assert.equal(wholesale1.salePrice, 1160);
  assert.equal(wholesale1.orgPrice, 580);
  assert.equal(wholesale1.listPrice, 1740);
  assert.equal(wholesale1.options[0].optionBarcodeNo, "OB000000000999");
  assert.equal(wholesale1.options[0].finalSalePriceKrw, 1160);
  assert.equal(wholesale1.options[0].additionalAmountKrw, 0);

  assert.equal(wholesale2.salePrice, 1210);
  assert.equal(wholesale2.orgPrice, 610);
  assert.equal(wholesale2.listPrice, 1820);

  assert.equal(retail2.salePrice, 1470);
  assert.equal(retail2.orgPrice, 740);
  assert.equal(retail2.listPrice, 2210);

  for (const channel of payload.channels) {
    assert.equal(
      channel.orgPrice,
      resolveProductLaunchBasePurchasePriceKrw(channel.salePrice),
    );
    assert.equal(channel.salePrice % 10, 0);
    assert.equal(channel.orgPrice % 10, 0);
    assert.equal(channel.listPrice % 10, 0);
    for (const option of channel.options) {
      assert.equal(option.finalSalePriceKrw % 10, 0);
      assert.equal(option.additionalAmountKrw % 10, 0);
    }
  }
});

test("A new SEO listing uses current wholesale ratios while replay keeps the original prices", () => {
  const original = item();
  original.shoplingProducts = { wholesale1: { goodsKey: "12345" } };
  const [option] = original.orderOptions;
  option.baseSalePriceKrw = 10000;
  original.orderOptions.push({
    ...option, barcode: "BTEST-2", optionBarcodeNo: "OB000000000998",
    saleOption: "대형", baseSalePriceKrw: 11000,
  });
  const policy = { channelMultipliers: { wholesale1: 1.1, wholesale2: 1.15, wholesale3: 1 } };
  const saved = structuredClone({ original, policy });
  const build = (scope) => buildProductLaunchShoplingPayload(
    original, policy, "new-seo-listing", undefined, undefined, scope,
  ).channels;
  const prices = (channels) => channels.slice(0, 3).map(c => c.salePrice);
  const current = build("new-seo-listing");
  assert.deepEqual(prices(current), [10000, 11500, 11000]);
  assert.deepEqual(current.slice(0, 3).map(c => c.options[1].additionalAmountKrw), [1000, 1150, 1100]);
  assert.deepEqual(prices(build("existing")), [11000, 11500, 10000]);
  assert.deepEqual(prices(build(undefined)), [11000, 11500, 10000]);
  assert.deepEqual({ original, policy }, saved);
});
