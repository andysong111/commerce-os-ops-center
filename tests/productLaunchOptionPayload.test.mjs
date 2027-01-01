import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProductLaunchShoplingPayload } from '../src/lib/productLaunchTrackerShopling.ts';
import { buildLegacySeoShoplingPayload } from '../src/lib/legacySeoShoplingPayload.ts';

const cases=[
  [['색상 랜덤'],'색상'],
  [['라임','블랙','퍼플','블루','카키'],'색상'],
  [['진핑크 6핀','진핑크 3핀','연핑크 6핀','연핑크 3핀','스카이 6핀','스카이 3핀'],'색상'],
  [['액자형1p','볼트형1p'],'형태'],
];
function fixture(values,title) {
  return {id:'test-only',modelNumber:'AAA999',productName:'테스트 상품',selfCodeBase:'TEST',shoplingCategory:'생활/건강>수납',detailPageAsset:{html:'<p>테스트</p>',mainImageUrl:'https://example.invalid/a.jpg'},orderOptions:values.map((saleOption,i)=>({optionName:title,saleOption,barcode:`BAA1-${i+1}`,optionBarcodeNo:String(i+100).padStart(12,'0'),baseSalePriceKrw:1000+i*100,unitCostKrw:500,stock:9+i}))};
}
for(const [name,build] of [['normal',buildProductLaunchShoplingPayload],['legacy',buildLegacySeoShoplingPayload]]) {
  test(`${name}: inferred and explicit semantic titles produce identical complete payloads`,()=>{
    for(const [values,title] of cases) {
      const original=fixture(values,'옵션'),snapshot=structuredClone(original);
      const inferred=build(original,{},'test-only-request');
      const explicit=build(fixture(values,title),{},'test-only-request');
      assert.deepEqual(inferred,explicit);
      assert.deepEqual(original,snapshot);
      assert.equal(inferred.channels.length,6);
      for(const channel of inferred.channels) {
        assert.deepEqual(channel.options.map(o=>o.saleOption),values);
        assert.deepEqual(channel.options.map(o=>o.barcode),snapshot.orderOptions.map(o=>o.barcode));
        assert.deepEqual(channel.options.map(o=>o.optionBarcodeNo),snapshot.orderOptions.map(o=>o.optionBarcodeNo));
      }
    }
  });
  test(`${name}: single-item and incomplete assortments are not expanded`,()=>{
    const single=build(fixture(['단품'],'옵션'),{},'test-only-request');
    assert.equal(single.channels[0].options.length,1);
    assert.equal(single.channels[0].options[0].optionName,'단품');
    const partial=build(fixture(['진핑크 6핀','스카이 3핀'],'옵션'),{},'test-only-request');
    assert.deepEqual(partial.channels[0].options.map(o=>o.saleOption),['진핑크 6핀','스카이 3핀']);
  });
}

test('legacy: explicit wholesale1 surcharge is preserved and conservatively scaled per channel',()=>{
  const item=fixture(['3핀','6핀'],'종류');
  item.orderOptions=item.orderOptions.map((option,index)=>({
    ...option,
    baseSalePriceKrw:1000,
    legacySeoWholesale1AdditionalAmountKrw:index===0?0:360,
  }));
  const policy={channelMultipliers:{wholesale1:1.1,wholesale2:1.15,wholesale3:1,wholesale4:1.3,retail1:1.3,retail2:1.4}};
  const payload=buildLegacySeoShoplingPayload(item,policy,'surcharge-test');
  assert.deepEqual(
    Object.fromEntries(payload.channels.map(channel=>[channel.key,channel.options.map(option=>option.additionalAmountKrw)])),
    {
      wholesale1:[0,360],
      wholesale2:[0,380],
      wholesale3:[0,330],
      wholesale4:[0,430],
      retail1:[0,430],
      retail2:[0,460],
    },
  );
  for(const channel of payload.channels) {
    assert.equal(channel.options[0].finalSalePriceKrw,channel.salePrice);
    assert.equal(
      channel.options[1].finalSalePriceKrw,
      channel.salePrice+channel.options[1].additionalAmountKrw,
    );
  }
  const normal=buildProductLaunchShoplingPayload(item,policy,'normal-ignores-legacy-surcharge');
  assert.deepEqual(normal.channels.flatMap(channel=>channel.options.map(option=>option.additionalAmountKrw)),Array(12).fill(0));
});

test('legacy: invalid explicit wholesale1 surcharge fails closed',()=>{
  const item=fixture(['기본','추가'],'종류');
  item.orderOptions[1].legacySeoWholesale1AdditionalAmountKrw=-1;
  assert.throws(
    ()=>buildLegacySeoShoplingPayload(item,{},'invalid-surcharge'),
    /도매1 추가금이 올바르지 않습니다/,
  );
});
