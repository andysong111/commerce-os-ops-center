import test from "node:test";
import assert from "node:assert/strict";
import { bestVariants, copyChoice, filterCatalog, initialFilter, registration, retailFor, saving, urls } from "../src/lib/partnerCatalog.ts";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "../src/lib/productGroupMarketRegistry.ts";
import { assemble, cafe, catalogGoods, dome, masterIndex, matchOffer, monthlyTotals, seasonSignal, uniqueLinks } from "../src/lib/partnerCatalogBuild.ts";
import { cafeObservation, documentType, domemeObservation, domemePhoto, maxAge, maxDocumentBytes, sameListing, sameRetail, selection } from "../src/lib/partnerCatalogVerify.ts";

const now=new Date().toISOString();
const sku=(barcode,modelNo,optionName)=>({barcode,modelNo,optionName,skuActive:true,productStatus:"ACTIVE",productName:"시범 상품"});
const input=[sku("BAA1-1","AAA001","블루"),sku("BAA1-2","AAA001","레드"),sku("BAA1-3","AAA002","단품")];
const {skus}=masterIndex(input);
const row=(goods_key,optPtnOptCd,optionName)=>({goods_key,optPtnOptCd,optionName,optStatus:"B",sale_status:"B",prod_group:"도매1번"});
const rows=[row("101","BAA1-1","색상: 블루"),row("101","BAA1-2","색상: 레드"),row("102","BAA1-3","단품")];
const {goods}=catalogGoods(rows,skus);
const link=(key,code,mall=dome)=>({key,code,id:key,mall,account:"sample"});
const opts=[{name:"레드",available:true,surcharge:450},{name:"블루",available:true,surcharge:0}];
const observed=(i,code,overrides={})=>({link:link(goods[i].key,code),base:4200,pack:1,onSale:true,
  stock:10,checkedAt:now,state:"observed",options:i===0?opts:[],...overrides});
const multi=matchOffer(goods[0],observed(0,"123"));
const single=matchOffer(goods[1],observed(1,"456"));
const retail=matchOffer(goods[0],observed(0,"789",{link:link("101","789",cafe),base:4090}));
const data={items:assemble(skus,[],[multi,retail,single]),proofs:[
  {kind:"식검",model:"AAA001",visible:false},{kind:"KC",model:"AAA002",visible:true},
]};
test("reject B code collisions, inactive rows, model conflicts and product-level aliases",()=>{
  assert.equal(masterIndex([...input,sku(" baa1–1 ","AAA002",""),{...input[2],skuActive:false}]).skus.length,2);
  assert.equal(masterIndex([{...input[0],productStatus:"ARCHIVED"}]).skus.length,0);
  assert.equal(masterIndex([sku("BAB9-9","AAA074-1","")]).skus.length,1);
  for(const bad of [{model_no:"AAA002"},{optPtnOptCd:null,ptn_goods_cd:"BAA1-1"},{sale_status:"E"},{prod_group:"소매3"}]){
    assert.equal(catalogGoods([{...rows[0],...bad}],skus).goods.length,0);
  }
  assert.equal(catalogGoods([rows[0],rows[0]],skus).goods.length,0);
  assert.equal(uniqueLinks([link("101","123"),link("102","123")],goods,new Set([dome+"/sample"])).length,0);
  assert.equal(uniqueLinks([link("101","123")],goods,new Set()).length,0);
});
test("choose cheapest verified listing per B, preserve split options under one model",()=>{
  const split=catalogGoods([row("103","BAA1-2","단품")],skus).goods[0];
  const page=matchOffer(split,observed(1,"999",{link:link("103","999"),base:4100}));
  const more=matchOffer(goods[0],observed(0,"124",{base:5200}));
  const items=assemble(skus,[],[multi,page,more,retail]);
  assert.equal(items.length,1);
  assert.deepEqual(items[0].listings.map(l=>l.code),["999","123"]);
  assert.deepEqual(items[0].listings[0].variants[0],{b:"BAA1-2",name:"레드",amount:4100,extra:0});
  assert.equal(items[0].compare.retail,4540);
  assert.equal(multi.listing.variants[1].amount,4650);
  assert.equal(single.listing.variants[0].name,"단품");
  assert.equal(saving(data.items[0].compare).label,"2.62% 저렴");
  assert.equal(saving({wholesale:1000,retail:1010}).label,"1% 높음");
});
test("sale, stock, pack and unique option names required for a verified price",()=>{
  for (const bad of [{state:"unavailable"},{base:0},{pack:3},{onSale:false},{stock:0},{options:[]},
    {options:[opts[0],opts[0]]},{options:[{...opts[1],available:false}]}])
    assert.equal(matchOffer(goods[0],observed(0,"123",bad)),null);
  assert.equal(assemble(skus,[],[retail]).length,0);
});
test("filters use the same variant for B code, option name and price and never disclose hidden certificates",()=>{
  function run(f) {return filterCatalog(data,{...initialFilter,...f}).map(i=>i.model)}
  assert.deepEqual(run({options:"옵션 있음",q:"시범 레드",low:"4650",high:"4650"}),["AAA001"]);
  assert.deepEqual(run({q:"BAA1-1",low:"4650"}),[]);
  assert.deepEqual(run({kind:"식검"}),[]);
  assert.deepEqual(run({kind:"전체",options:"단품"}),["AAA002"]);
  assert.deepEqual(run({cheap:true,store:true,high:"4090"}),["AAA001"]);
  assert.deepEqual(run({q:"AAA002"}),["AAA002"]);
});
test("short archives compare only consecutive complete seasons and explicitly label the observed window",()=>{
  const records=[500, 8, 9, 1, 2, 4, 6].map((n,i)=>({
    month:"2026-"+String(i+5).padStart(2,"0"),units:{"BAA1-1":n}
  }));
  const measured=seasonSignal(records,["BAA1-1","BAA1-1"]);
  assert.equal(measured.signal.season,null);
  assert.equal(measured.signal.peak,null);
  assert.deepEqual(measured.observed,{season:"여름",peak:6,first:"2026-06",last:"2026-11"});
  const items=assemble(skus,records,[multi],"2026-11");
  assert.equal(filterCatalog({items,proofs:[]},{...initialFilter,season:"여름"}).length,1);
  assert.equal(filterCatalog({items,proofs:[]},{...initialFilter,season:"봄"}).length,0);
  assert.equal(JSON.stringify(items).includes("units"),false);
  assert.equal(assemble(skus,records,[multi],"2026-12")[0].observed,undefined);
  for (const incomplete of [records.slice(0,6),records.filter((_,i)=>i!==2),records.slice(2),
      records.map(r=>({...r,units:{"BAA1-1":5}})),
      records.map((r,i)=>({...r,units:{"BAA1-1":i===2?51:0}}))]) {
    assert.equal(seasonSignal(incomplete,["BAA1-1"]).observed,undefined);
  }
  const crossYear=["2025-09","2025-10","2025-11","2025-12","2026-01","2026-02"].map((month,i)=>({
    month,units:{"BAA1-1":i>=3?6:2}
  }));
  assert.equal(registration(seasonSignal(crossYear,["BAA1-1"]).observed.peak),"10월");
});
test("full months only, missing history is not zero, no absolute sales exposed, registration wraps the year",()=>{
  const records=Array.from({length:12},(_,i)=>({month:"2026-"+String(i+1).padStart(2,"0"),units:{"BAA1-1":i===0||i===1?15:1}}));
  const trend=seasonSignal(records,["BAA1-1","BAA1-1"]);
  assert.deepEqual(trend.signal,{season:"겨울",peak:1,trend:null});
  assert.equal(registration(1),"11월");assert.equal(registration(12),"10월");assert.equal(registration(7),"5월");
  for (const [month,expected] of [[3,"봄"],[6,"여름"],[9,"가을"],[12,"겨울"]]) {
    const dates=records.map((r,i)=>({...r,units:{"BAA1-1":i===month-1||i===month%12 ? 20 : 1}}));
    const {signal}=seasonSignal(dates,["BAA1-1"]);
    assert.equal(signal.season,expected);
    assert.equal(signal.peak,month);
  }
  assert.equal(seasonSignal(records.slice(1),["BAA1-1"]).signal.season,null);
  assert.equal(JSON.stringify(assemble(skus,records,[multi])).includes("units"),false);
  assert.equal(seasonSignal(records.map(m=>({...m,units:{"BAA1-1":10}})),["BAA1-1"]).signal.season,null);
  const report={month:"2026-11",through:"2026-11-30",quality:{ordersRead:2},days:[
    {day:"2026-11-19",bcode:"BAA1-1",orderUnits:3},{day:"2026-11-29",bcode:"unknown",orderUnits:52}]};
  assert.deepEqual(monthlyTotals(report,report.through).units,{"BAA1-1":3});
  assert.throws(()=>monthlyTotals({...report,through:"2026-11-28"},report.through));
});
test("do not accept mismatched, out-of-stock or login pages at copy time",()=>{
  const l=link("101","123"), address=urls("123").도매매;
  const ok="상품번호 : 123 도소매사우루스2 재고수량 9,999개 장바구니 구매하기";
  assert.ok(domemeObservation(l,ok,address,now).onSale);
  for(const html of [ok.replace("123","456"),ok.replace("9,999","0"),"로그인 <script>"+ok+"</script>",ok.replace("도소매사우루스","타사")])
    assert.equal(domemeObservation(l,html,address,now).onSale,false);
  assert.ok(!domemeObservation(l,ok,"https://example.org/s/123",now).onSale);
  assert.throws(()=>urls("123?other"));
  const requested=[{model:"AAA001",code:"123",b:"BAA1-2"}];
  assert.equal(selection(data.items,requested)[0].retail.variant.name,"레드");
  assert.throws(()=>selection(data.items,[{model:"AAA001",code:"123"}]));
  assert.throws(()=>selection(data.items,[{...requested[0],b:"BAA1-99"}]));
  assert.deepEqual(copyChoice(filterCatalog(data,{...initialFilter,q:"BAA1-2"})[0]),{code:"123",b:"BAA1-2"});
  assert.equal(copyChoice(data.items.find(p=>!p.store)),undefined);
  assert.throws(()=>selection(data.items,[...requested,...requested]));
  assert.throws(()=>selection(data.items,[{model:"AAA002",code:"123"}]));
  assert.throws(()=>selection(data.items,requested,Date.parse(now)+maxAge));
  assert.ok(!sameListing(multi.listing,{...multi.listing,base:1000}));
  assert.ok(!sameListing(multi.listing,{...multi.listing,variants:multi.listing.variants.slice(1)}));
});
test("Cafe24 independently identifies product and option, never infer option from the wholesale site",()=>{
  const l={...link("101","789",cafe),account:PRODUCT_GROUP_MARKET_REGISTRY.find(r=>r.mallKey===cafe).accountIdLabel}, url=urls("123","789").자사몰;
  const body='<script type="application/ld+json">'+JSON.stringify({"@type":"Product",url,offers:{
    "@type":"Offer",priceCurrency:"KRW",price:4100,availability:"https://schema.org/InStock"}})+'</script>';
  assert.equal(matchOffer(goods[0],cafeObservation(l,body,url,now)),null);
  const select='<select id="product_option_id1"><option value="**">선택</option><option value="1">레드 (+200원)</option></select>';
  const result=matchOffer(goods[0],cafeObservation(l,body+select,url,now));
  assert.equal(result.listing.variants[0].amount,4300);
  const matches=markup=>sameRetail(result.listing,result.listing.variants[0],cafeObservation(l,body+markup,url,now));
  assert.ok(matches(select));
  const zero=matchOffer(goods[0],cafeObservation(l,body+select.replace(" (+200원)",""),url,now)).listing;
  assert.ok(!sameRetail(zero,zero.variants[0],cafeObservation(l,body,url,now)));
  assert.equal(matchOffer(goods[0],observed(0,"123",{stock:2,minimumQuantity:3})),null);
  for(const invalid of ["",select+select,select.replace("레드","블루"),select.replace("200","500"),
    select.replace("레드","레드 [품절]"),select.replace('value="1"','disabled value="1"')])
    assert.ok(!matches(invalid));
  assert.equal(matchOffer(goods[0],cafeObservation(l,body.replace("789","123")+select,url,now)),null);
});
test("only the main store thumbnail may replace an unavailable master photo",()=>{
  const url="https://cdn1.domeggook.com/upload/item/2026/01/01/sample/sample_img_760?hash="+"b".repeat(32);
  const image='<img src="'+url+'" class="mainThumb" id="lThumbImg">';
  assert.equal(domemePhoto(image),url);
  assert.equal(domemePhoto(image.replace("https:","")),url);
  for (const unsafe of [image.replace("lThumbImg","banner"),image.replace("cdn1.","example."),
    image.replace("?hash=","?token="),image.replace(" src="," data-src=")])
    assert.equal(domemePhoto(unsafe),null);
});
test("certificate upload rejects spoofed or oversized files",()=>{
  assert.equal(documentType(Buffer.from("%PDF-1.7\n%%EOF")),"application/pdf");
  assert.throws(()=>documentType(Buffer.from("<html>file</html>")));
  assert.throws(()=>documentType(Buffer.from("%PDF-1.4 fake")));
  assert.throws(()=>documentType(new Uint8Array(maxDocumentBytes+1)));
});
test("a single colour split over two channels uses the master's B code label and its own price and URL",()=>{
  const split=catalogGoods([row("103","BAA1-1","단품"),row("104","BAA1-2","단품")],skus).goods;
  const offers=split.flatMap((g,i)=>[dome,cafe].map((mall,j)=>
    matchOffer(g,observed(1,String(1000+i*2+j),{link:link(g.key,String(1000+i*2+j),mall),base:4200+500*i-50*j}))));
  const items=assemble(skus,[],[...offers,multi]);
  assert.equal(items.length,1);
  const found=filterCatalog({items,proofs:[]},{...initialFilter,q:"BAA1-2",store:true,low:"4650",high:"4650"});
  assert.equal(found.length,1);
  assert.equal(found[0].focusB,"BAA1-2");
  const best=bestVariants(found[0].listings);
  assert.equal(best.length,2);
  const red=best.find(v=>v.variant.b==="BAA1-2");
  assert.equal(red.variant.name,"레드");
  assert.equal(red.code,"123");
  assert.equal(retailFor(found[0],red.variant).listing.code,"1003");
});
test("a gap in recent monthly orders does not permit a trend even for a popular model",()=>{
  const months=Array.from({length:6},(_,i)=>({month:"2026-0"+(i+1),units:{"BAA1-1":i===5?80:1}}));
  assert.equal(assemble(skus,months,[multi],"2026-06")[0].trend,"상승");
  assert.equal(assemble(skus,months,[multi],"2026-07")[0].trend,null);
  assert.equal(assemble(skus,months.slice(1),[multi],"2026-06")[0].trend,null);
});
