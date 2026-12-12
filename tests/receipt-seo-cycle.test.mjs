import assert from "node:assert/strict";
import test from "node:test";
import { loadPurchaseCycleModule } from "./helpers/purchaseCycleHarness.mjs";
import { checkReceiptCardScope, receiptScopedCard } from "../src/lib/receiptSeoCardScope.ts";
import { legacySeoRegistrationExclusion } from "../src/lib/legacySeoRegistrationPolicy.ts";
import { PRODUCT_LAUNCH_CHANNELS as channels } from "../src/lib/productLaunchTrackerShopling.ts";
import { buildInternalMallPriceTargets, internalPriceGroupTarget } from "../src/lib/internalChinaPriceGroupPolicy.ts";
import { buildReceiptCycle, receiptSavedMarketPricesMatch, receiptMarketBudget, enrolledReceiptBarcodeProofs, receiptCycleComplete, receiptCycleCostHash, receiptCycleRunId, verifiedCycleChannels } from "../src/lib/receiptSeoCycle.ts";
import { receiptExplicitUnits } from "../src/lib/receiptSeoPortfolio.ts";
import { recoveredMarketProof, receiptHandoff } from "../src/lib/receiptRemainingDisposition.ts";
import { batchFor, initialProgress } from "../src/lib/receiptCorrectionExecution.ts";

const barcode = "BCC3-2", draft = "november", owner = "owner", card = "card";
const basis = {barcode,draftId:draft,receiptId:"delivery",unitCostKrw:129,unitsPerOrder:1};
const channelRows = channels.map((c,i)=>({channel_key:c.key,goods_key:String(120001+i)}));
const prices = channels.map(c=>{
  const price = internalPriceGroupTarget({latestCostKrw:129,unitsPerOrder:1,productGroup:c.label});
  return {...c,salePrice:price,listPrice:price*2,options:[{barcode,stockStatus:"ON_SALE",finalSalePriceKrw:price,additionalAmountKrw:0}]};
});
const payload={receiptDraftId:draft,receiptOptionCosts:[basis],channels:prices};
const groups=verifiedCycleChannels(payload,{rows:channelRows},draft);
const goods=groups.map(g=>g.goodsKey);
const run=receiptCycleRunId(owner,draft,card);
const line={...basis,receivedAt:1,quantity:25,priceReady:false,saleReady:false,costVerified:true,
  registrationCost:{unitCostKrw:129,listings:[{goodsKey:"110538",unitsPerOrder:1}]}};
const cardRow={id:card,name:"실뜯개",model:"AAA",codes:[barcode],goodsKeys:["110538"],materialError:"",priorUpload:true};
const ledger=groups.map(g=>({goods_key:g.goodsKey,launch_item_id:card,profile:g.profile,status:"sent",market_status:"sent"}));
const registry=channels.map((c,i)=>({launch_item_id:card,goods_key:goods[i],product_group_key:c.key,product_group_label:c.label,shopling_status:"success"}));
const job={launch_item_id:card,run_id:run,input_payload:{receiptDraftId:draft},status:"ready",registration_status:"success",
  registration_job_id:"original",registration_payload:{goodsKeys:goods}};
const input={owner,lines:[line],cards:[cardRow],isolatedIds:new Set(),lifecycle:[],jobs:[job],registry,ledger,
  verifiedUploads:new Map([["original",{goodsKeys:goods,itemId:card,channels:groups}]]),enrolled:new Map([[run,goods]]),marketSlots:10,productSlots:10};
const check=(changes={})=>buildReceiptCycle({...input,...changes},draft).rows;

test("stage seven requires a click and a completed receipt before it can start registration",async()=>{
  const storage=new Map(), requests=[], dispatches=[];
  let complete=false;
  const row={draftId:draft,runId:"gray",state:"READY"};
  const foreign={...row,draftId:"other",runId:"old"};
  const client=loadPurchaseCycleModule("src/lib/receiptCycleClient.ts",{
    "./receiptCorrectionRunner":{},
    "./receiptSeoClient":{
      fetchReceiptSeo:async()=>[row,foreign],hasReceiptSeoIntent:()=>false,
      advanceReceiptSeo:async(_id,rows)=>{dispatches.push(rows.map(r=>r.runId).join(","));return "ok";}
    }
  },{
    navigator:{locks:{request:(_key,_opts,callback)=>callback({})}},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    fetch:async target=>{requests.push(target);return Response.json({done:complete,scope:"inbound",codes:["BCA5-1"]});}
  });
  const advance=start=>client.advanceReceiptCycle(draft,"2026-11",[row,foreign],start,()=>true,()=>{});
  await advance(false);
  assert.equal(requests.length,0);
  await assert.rejects(()=>advance(true),/6단계/);
  assert.equal(storage.size,0);
  assert.deepEqual(dispatches,[]);
  complete=true;
  await advance(true);
  assert.deepEqual(dispatches,["gray"]);
  assert.ok(requests.every(url=>url.includes("manual-transmission?draftId=november&month=2026-11")));
  storage.set("commerceOs.receiptCycle.v1."+draft,JSON.stringify({phase:"correction",proof:{draftId:draft,month:"2026-11",ids:[]},runIds:["gray"]}));
  await advance(false);
  assert.deepEqual(dispatches,["gray"]);
  assert.equal(storage.size,0);
});

test("physical review is a user-scoped save and cannot enqueue or enroll a product",async()=>{
  const saved=[];
  const ctx={identity:{userId:owner}};
  const api=loadPurchaseCycleModule("src/app/api/china-order-manager/receipt-seo/route.ts",{
    "@/lib/receiptSeoEnrollment":{},
    "@/lib/opsLoginBypass":{isSameOriginOpsRequest:req=>req.headers.get("origin")==="https://ops.test"},
    "@/lib/seoTitleLedgerServer":{requireSeoTitleLedgerContext:()=>({ok:true,value:ctx})},
    "@/lib/monthlyPriceCore":{purchaseRunDraftId:id=>id},
    "@/lib/receiptSeoStore":{confirmWarehouseOptions:async(context,id,item,revision)=>{
      if(revision!=="current")throw Error("stale");
      saved.push([context.identity.userId,id,item,revision]);
    }}
  });
  const confirm=(origin,revision)=>api.POST(new Request("https://ops.test/api",{method:"POST",headers:{origin},
    body:JSON.stringify({action:"confirmWarehouseOptions",itemId:card,draftId:draft,revision})}));
  assert.equal((await confirm("https://other.test","current")).status,403);
  assert.equal((await confirm("https://ops.test","old")).status,409);
  assert.deepEqual(saved,[]);
  assert.equal((await confirm("https://ops.test","current")).status,200);
  assert.deepEqual(saved,[[owner,draft,card,"current"]]);
});

test("receipt draft scopes fresh rounds; completed November does not cover December or a new barcode",()=>{
  assert.equal(groups.length,6);
  assert.ok(receiptCycleComplete(check(),[barcode],draft));
  assert.equal(receiptCycleComplete(check(),[barcode,"BGA2-3"],draft),false);
  const december=buildReceiptCycle({...input,lines:[line,{...line,draftId:"december",receivedAt:2}]},"december").rows[0];
  assert.equal(december.state,"NEW");
  assert.notEqual(december.runId,run);
  assert.equal(check({lines:[line,{...line,barcode:"BGA2-3"}]}).find(r=>r.barcode==="BGA2-3").state,"HOLD");
  const partial=check({ledger:ledger.slice(0,5)});
  assert.equal(partial[0].state,"RESUME");
  assert.deepEqual(partial[0].groups.filter(g=>!g.sent).map(g=>g.profile),["소매2"]);
  assert.equal(receiptCycleComplete(partial,[barcode],draft),false);
  assert.equal(check({registry:registry.slice(0,5)})[0].state,"HOLD");
  assert.equal(check({ledger:[...ledger.slice(0,5),{...ledger[5],status:"claimed",market_status:"submit_armed"}]})[0].state,"HOLD");
});
test("an explicitly approved receipt is first when the current registration allowance is one item",()=>{
  const otherCode="BCC3-3";
  const rows=check({jobs:[],marketSlots:1,lines:[line,{...line,barcode:otherCode}],
    cards:[cardRow,{...cardRow,id:"z",codes:[otherCode],approvedForReceipt:true}]});
  assert.equal(rows.find(r=>r.barcode===otherCode).state,"NEW");
  assert.equal(rows.find(r=>r.barcode===barcode).state,"HOLD");
});

test("full market queue only allows preparing fresh material and never includes the deferred warehouse item",async()=>{
  const [row]=check({jobs:[],marketSlots:0});
  assert.equal(row.state,"HOLD");
  assert.equal(row.preparation,"can_prepare");
  const review={revision:"v1",options:["black 100개","khaki 100개"]};
  const [deferred]=check({jobs:[],marketSlots:0,cards:[{...cardRow,excluded:"창고 대기",warehouseReview:review}]});
  assert.equal(deferred.preparation,undefined);
  assert.deepEqual(deferred.warehouseReview,review);
  assert.equal(check({jobs:[],cards:[{...cardRow,materialError:"카테고리 없음"}],marketSlots:0})[0].preparation,undefined);
  const preparedJob={...job,registration_status:"idle",input_payload:{receiptDraftId:draft,receiptCostHash:row.costHash}};
  assert.equal(check({jobs:[preparedJob],marketSlots:0})[0].preparation,"prepared");
  assert.equal(check({jobs:[preparedJob],marketSlots:1})[0].state,"READY");
  const requests=[];
  const client=loadPurchaseCycleModule("src/lib/receiptSeoClient.ts",{"./seoMarketBrowserBridge":{}},{
    crypto:{randomUUID:()=>"test-batch"},fetch:async(url,opts)=>{
      requests.push([url,JSON.parse(opts.body)]);return Response.json({ok:true,jobs:[{run_id:row.runId}]});
    }});
  await client.prepareReceiptSeo(draft,[row,row,deferred,{...row,draftId:"another",runId:"other"}]);
  assert.equal(requests.length,1);
  assert.equal(requests[0][0],"/api/seo-run-jobs");
  assert.deepEqual(requests[0][1].runs,[{id:card,runId:row.runId,autoQueueShoplingRegistration:false}]);
  assert.equal(requests[0][1].receiptPreparation[row.runId],row.costHash);
  await assert.rejects(client.prepareReceiptSeo(draft,[deferred]),/준비할 상품이 없습니다/);
  assert.equal(requests.length,1);
});

test("six original groups must contain each received option for this round at its own policy price",()=>{
  const changed=structuredClone(payload);
  changed.channels[2].options[0].finalSalePriceKrw+=10;
  assert.deepEqual(verifiedCycleChannels(changed,{rows:channelRows},draft)[2].codes,[]);
  assert.deepEqual(verifiedCycleChannels(payload,{rows:channelRows},"another"),[]);
  assert.deepEqual(verifiedCycleChannels(payload,{rows:[...channelRows,channelRows[0]]},draft),[]);
  const members=groups.map(g=>({runId:run,profile:g.profile,goodsKey:g.goodsKey,barcodes:[barcode]}));
  assert.ok(enrolledReceiptBarcodeProofs(members).has(barcode));
  assert.equal(enrolledReceiptBarcodeProofs(members.slice(1)).size,0);
  assert.equal(enrolledReceiptBarcodeProofs([...members,{...members[0],runId:"unrelated"}]).size,0);
});
test("market submission requires saved mall prices for these six keys and the received options",()=>{
  const scoped={...payload,receiptRunId:run};
  const verifiedMallRows=prices.flatMap((p,i)=>buildInternalMallPriceTargets({productGroup:p.label,groupTargetPrice:p.salePrice})
    .map(m=>({goodsKey:goods[i],mallKey:m.mallKey,sale:m.targetPrice,consumer:m.targetPrice*2})));
  const policy={status:"success",receiptRunId:run,requestId:"price-run",verifiedMallRows};
  const matches=(p=policy)=>receiptSavedMarketPricesMatch(scoped,{rows:channelRows},p);
  assert.ok(matches());
  assert.equal(matches({...policy,receiptRunId:"previous-month"}),false);
  const ably=verifiedMallRows.find(r=>r.mallKey==="SMALL_00112");
  assert.equal(ably.sale,prices.find(p=>p.label==="소매1").salePrice+3000);
  assert.equal(matches({...policy,verifiedMallRows:verifiedMallRows.filter(r=>r!==ably)}),false);
  assert.equal(matches({...policy,verifiedMallRows:verifiedMallRows.map(r=>r===ably?{...r,sale:r.sale-3000,consumer:(r.sale-3000)*2}:r)}),false);
  assert.equal(matches({...policy,verifiedMallRows:[...verifiedMallRows,ably]}),false);
  assert.equal(matches({...policy,status:"pending"}),false);
  assert.equal(matches({...policy,verifiedMallRows:verifiedMallRows.map(r=>({...r,goodsKey:"999999"}))}),false);
});

test("waiting for receipt prices preserves the marketplace queue until this original job is ready",async()=>{
  const id="ad9bedc1-0603-4e18-bd40-47f8c9744ca4";
  const scoped={...payload,receiptRunId:run};
  const now=new Date().toISOString();
  const tables={
    shopling_market_auto_orchestrations:{id:"market",owner_id:owner,run_ids:[run],created_at:now,state:"waiting_upload"},
    seo_run_jobs:[{run_id:run,registration_status:"success",registration_job_id:id}],
    product_launch_upload_jobs:[{id,launch_item_id:card,payload:scoped,result:{rows:channelRows},completed_at:now}],
    product_launch_items:[{item_id:card,policy:{status:"pending",receiptRunId:run}}]
  };
  const db={from(table){
    assert.ok(Object.hasOwn(tables,table));
    const query={select(){return this},eq(){return this},in(){return this},limit(){return this},maybeSingle(){return this},
      then(resolve){resolve({data:tables[table]})}};
    return query;
  }};
  const turns=[];
  const server=loadPurchaseCycleModule("src/lib/shoplingMarketAutoOrchestrationServer.ts",{
    "./receiptSeoCycle":{receiptSavedMarketPricesMatch},"./shoplingCardQueueStore":{updateCardQueue(input){turns.push(input.action);return {state:"queued",position:1}}},
    "@/lib/supabase/admin":{createSupabaseAdminClient:()=>db},"@/lib/seoRunJobServer":{},
    "@/lib/shoplingMarketAutoResumePolicy":{normalizeMarketAutoRunIds:values=>values},"@/lib/seoShoplingProductDbCapacity":{},
    "@/lib/shoplingMarketAutoReconnectPolicy":{},"@/lib/seoProhibitedKeywordPolicy":{}
  });
  for(let poll=0;poll<2;poll++) assert.equal((await server.pollMarketAutoAgent("token","agent")).reason,"receipt_mall_price_readback");
  assert.deepEqual(turns,[]);
  tables.product_launch_items[0].policy={status:"success",receiptRunId:run,requestId:"original",
    verifiedMallRows:prices.flatMap((price,i)=>buildInternalMallPriceTargets({productGroup:price.label,groupTargetPrice:price.salePrice})
      .map(m=>({goodsKey:goods[i],mallKey:m.mallKey,sale:m.targetPrice,consumer:m.targetPrice*2})))};
  assert.equal((await server.pollMarketAutoAgent("token","agent")).queuePosition,1);
  assert.deepEqual(turns,["take"]);
});

test("missing account limits allow serial receipt registration within the verified Shopling capacity",()=>{
  const market={blocked:true,safeBatchCount:0,reasonCodes:["REQUIRED_MARKET_CAPACITY_MISSING"]};
  const product={blocked:false,safeNewProductCount:650};
  const budget=(m=market,p=product,at="now",cycle=true)=>receiptMarketBudget(m,p,at,"original",cycle);
  assert.deepEqual(budget(),{marketLimit:650,marketObservedAt:"original"});
  assert.equal(check({jobs:[],marketSlots:budget().marketLimit-10,productSlots:640})[0].state,"NEW");
  assert.deepEqual(budget(market,product,"later"),budget());
  assert.equal(budget(market,{...product,safeNewProductCount:1}).marketLimit,1);
  assert.equal(budget(market,{...product,blocked:true}).marketLimit,0);
  assert.equal(budget({...market,reasonCodes:["ACTIVE_COUNT_EXCEEDS_MAXIMUM"]}).marketLimit,0);
  assert.equal(budget({...market,blocked:false,safeBatchCount:0}).marketLimit,0);
  assert.equal(budget(market,product,"now",false).marketLimit,0);
});

test("only an unchanged failed preparation offers a checkpoint retry from the receipt page",async()=>{
  const failed={...job,status:"failed",updated_at:"2026-12-11T11:13:02Z",registration_status:"idle",registration_job_id:"",
    input_payload:{receiptDraftId:draft,autoQueueShoplingRegistration:false,receiptCostHash:receiptCycleCostHash([basis])}};
  const row=check({jobs:[failed],marketSlots:0})[0];
  assert.deepEqual(row.checkpointRetry,{name:cardRow.name,revision:failed.updated_at});
  for (const change of [{status:"queued"},{status:"ready"},{archived_at:failed.updated_at},{registration_status:"failed"},
    {registration_job_id:"original"},{input_payload:{...failed.input_payload,receiptCostHash:"stale"}},
    {input_payload:{...failed.input_payload,receiptDraftId:"other"}},{input_payload:{...failed.input_payload,autoQueueShoplingRegistration:true}}]) {
    assert.equal(check({jobs:[{...failed,...change}]})[0].checkpointRetry,undefined);
  }
  const requests=[];
  const client=loadPurchaseCycleModule("src/lib/receiptSeoClient.ts",{"./seoMarketBrowserBridge":{}},{
    fetch:async(url,options)=>{requests.push([url,JSON.parse(options.body)]);return Response.json({ok:true,jobs:[{run_id:run}]});}});
  await client.retryReceiptPreparation(draft,row);
  assert.deepEqual(requests,[["/api/seo-run-jobs",{action:"retry",receiptDraftId:draft,runIds:[run],revision:failed.updated_at}]]);
  await assert.rejects(client.retryReceiptPreparation("other",row));
  assert.equal(requests.length,1);
});

test("one operator action retries all distinct failed receipt runs across batches even after a lost response",async()=>{
  const rows=Array.from({length:21},(_,i)=>({draftId:draft,runId:"run-"+i,model:"model-"+i,checkpointRetry:{revision:"rev-"+i}}));
  const requests=[];
  const client=loadPurchaseCycleModule("src/lib/receiptSeoClient.ts",{"./seoMarketBrowserBridge":{}},{
    fetch:async(url,options)=>{
      const body=JSON.parse(options.body);
      assert.equal(url,"/api/seo-run-jobs");
      requests.push(body);
      if(requests.length===1) throw Error("lost response");
      return Response.json({ok:true,jobs:[{run_id:"run-20"}],uncertain:[]});
    }});
  const result=await client.retryReceiptCheckpoints(draft,[...rows, rows[0],
    {...rows[0],draftId:"other",runId:"other"},{...rows[0],checkpointRetry:undefined,runId:"active"}]);
  assert.match(result,/재실행 접수 1\/21상품/);
  assert.match(result,/접수 확인 필요 model-0/);
  assert.deepEqual(requests.flatMap(request=>request.runIds),rows.map(row=>row.runId));
  assert.deepEqual(requests.map(request=>request.runIds.length),[20,1]);
});

test("newly sourced options can use explicit pack evidence; missing evidence or conflicting units stay on hold",()=>{
  const explicit=receiptExplicitUnits({orderOptions:[{barcode,saleOption:"단품"}]});
  const l={...line,registrationCost:{unitCostKrw:129,listings:[]}};
  assert.equal(check({lines:[l],jobs:[],cards:[{...cardRow,explicitUnits:explicit}]})[0].state,"NEW");
  assert.equal(check({lines:[l],jobs:[]})[0].state,"HOLD");
  assert.equal(check({jobs:[],cards:[{...cardRow,explicitUnits:{[barcode]:3}}]})[0].state,"HOLD");
  const ready={...job,registration_status:"idle",input_payload:{receiptDraftId:draft,receiptCostHash:receiptCycleCostHash([basis])}};
  assert.equal(check({jobs:[ready]})[0].state,"READY");
  assert.equal(check({jobs:[ready],lines:[{...line,registrationCost:{...line.registrationCost,unitCostKrw:140}}]})[0].state,"HOLD");
});
const old={id:"900001",key:"990001",mall:"SMALL_00069",account:"fixture-wholesale3",code:"81000001"};
const next={...old,id:"900002",code:"81000002"};
const recovery={goods_key:old.key,old_link:old.id,new_link:next.id,market_key:old.mall,market_login:old.account,market_product:next.code,profile:"도매3",bcodes:[barcode],receipt_hash:"a".repeat(64)};
const oldRow={link:old,codes:[barcode],group:"도매3",market:"도매꾹",price:"인상 필요",parent:"일치",options:"해당 없음",onSale:null,base:null,target:290,pack:1,details:[{optionId:"item",barcode,cost:129,units:1,offer:290,current:null,available:null}]};
test("a signed replacement must match the verified buyer listing, account, and original B-code",()=>{
  const oldEntry={r:oldRow,kind:"판매처 확인"},replacement={r:{...oldRow,link:next},kind:"반영 일치"};
  const observed={link:old,notPurchasable:true};
  assert.ok(recoveredMarketProof(oldEntry,replacement,recovery,observed));
  assert.equal(recoveredMarketProof(oldEntry,replacement,{...recovery,receipt_hash:""},observed),undefined);
  assert.equal(recoveredMarketProof(oldEntry,{...replacement,kind:"판매처 확인"},recovery,observed),undefined);
  assert.equal(recoveredMarketProof(oldEntry,replacement,recovery,{...observed,link:{...old,account:"other"}}),undefined);
});
test("a price handoff requires a matching original successful submission and a later blocked market lookup",()=>{
  const obs={link:old,state:"unavailable",checkedAt:"2026-12-11T05:00:00Z",reason:"마켓 조회 응답 403"};
  const receipt={popup:1,frame:0,token:batchFor("job",oldRow,{...initialProgress(),stages:["price"]}).token,rows:[{id:old.id,outcome:"success"}]};
  const outcome={id:old.id,result:"확인 필요",target:290,marketChecked:true,observed:obs,stages:["price"],receipts:[receipt]};
  const history={id:"job",source_event_id:"receipt:sample",finished_at:"2026-12-11T04:00:00Z",input_snapshot:{rows:[oldRow]},result_snapshot:{index:1,outcomes:[outcome]}};
  assert.equal(receiptHandoff(history,oldRow,{...oldRow,price:"확인 필요"},obs)?.deadline,"2026-12-18");
  assert.equal(receiptHandoff(history,oldRow,{...oldRow,target:300},obs),undefined);
  assert.equal(receiptHandoff(history,oldRow,oldRow,{...obs,notPurchasable:true}),undefined);
  assert.equal(receiptHandoff({...history,result_snapshot:{index:1,outcomes:[{...outcome,receipts:[]}]}},oldRow,oldRow,obs),undefined);
});

test("receipt-only approval binds each physical color, its canonical barcode and original materials",()=>{
  const options=["black","khaki"].map((label,i)=>({barcode:"BBZ1-"+(i+1),label,supplierOption:label,
    optionBarcodeNo:i?"000000000898":"000000000899",quantity:5,unitCostKrw:103}));
  const scope={schema:1,owner,draftId:draft,itemId:card,receiptId:"physical",model:"AAA189",productName:"sample",
    category:"fashion",optionName:"color",sourceGoodsKeys:["900001"],supplierUrl:"https://detail.1688.com/offer/999.html",
    detailImages:["https://example.com/correct.png"],mainImage:"https://example.com/cover.png",unitsPerOrder:1,options};
  const lines=options.map(o=>({...o,model:scope.model,draftId:draft,receiptId:"physical",costVerified:true,registrationCost:{unitCostKrw:o.unitCostKrw,listings:[]}}));
  const projection=new Map(options.map(o=>[o.barcode,o.optionBarcodeNo]));
  checkReceiptCardScope(scope,owner,draft,lines,projection);
  assert.throws(()=>checkReceiptCardScope(scope,owner,draft,lines,projection,"AWAITING_APPROVAL","final_review"), /AAA189 sample · 입고 옵션 2개 대조 완료 · 다른 상품 처리 후 마지막에 등록 여부 확인/);
  assert.throws(()=>checkReceiptCardScope(scope,owner,draft,lines,projection,"AWAITING_APPROVAL"), /등록 승인 대기/);
  assert.throws(()=>checkReceiptCardScope(scope,owner,"next-month",lines,projection));
  assert.throws(()=>checkReceiptCardScope(scope,"other",draft,lines,projection));
  assert.throws(()=>checkReceiptCardScope(scope,owner,draft,[lines[0]],projection));
  assert.throws(()=>checkReceiptCardScope(scope,owner,draft,lines,new Map(options.map((o,i)=>[o.barcode,options[1-i].optionBarcodeNo]))));
  const original={id:card,modelNumber:"AAA189",productName:"sample",shoplingCategory:"bedding",orderOptions:[]};
  const result=receiptScopedCard(original,scope);
  assert.equal(result.shoplingCategory,"fashion");
  assert.deepEqual(result.orderOptions.map(o=>o.optionBarcodeNo),options.map(o=>o.optionBarcodeNo));
  assert.equal(original.shoplingCategory,"bedding");
  assert.equal(legacySeoRegistrationExclusion(original).excluded,true);
  assert.equal(legacySeoRegistrationExclusion(result,true).excluded,false);
  assert.equal(legacySeoRegistrationExclusion({...result,discontinuation:{status:"confirmed"}},true).excluded,true);
  assert.equal(legacySeoRegistrationExclusion({...result,modelNumber:"AAA162"},true).excluded,true);
});
