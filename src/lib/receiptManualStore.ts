import { monthlyDb, loadMonthlyPriceStatus } from "./monthlyPriceStore";
import { monthlyMonth, purchaseRunDraftId } from "./monthlyPriceCore";
import { readReceiptJournal, readReceiptOnSaleStatus } from "./receiptOnSaleStore";
import { receiptOnSaleTargets } from "./receiptOnSaleCore";
import { storeInventoryOperation } from "./inventoryStockControl";
import { manualHash, manualProgress, receiptScope, receiptWorkflowMode, type ManualEvent } from "./receiptManualFlow";
import { resolveShoplingStockItem } from "./shopling/shoplingStockBatchService";
import { validateStockProductStep } from "./shopling/shoplingStockBatchPlan";
import { planShoplingGoodsKeyTransmission } from "./shopling/shoplingGoodsKeyTransmission";
import { applyShoplingOptionStatus, readShoplingStockVariants } from "./shopling/shoplingOptionStatus";
import { applyShoplingProductStatus } from "./shopling/shoplingProductStatus";
import { requireProductMasterInventoryIdentity } from "./productMasterInventoryIdentity";

import { assertStageLinks, confirmedReceiptRows, planMarketRows, serialCursor, validateBatchReceipt, type MarketLink, type SerialEvent, type SerialReceipt } from "./receiptSerialFlow";
import { receiptLinkScope, receiptMarketInUse, unusedReceiptMarketReason } from "./receiptMarketUsage";

const operation = "RECEIPT_MANUAL_TRANSMISSION";
async function writeEvent(draftId: string, event: ManualEvent & SerialEvent) {
  return storeInventoryOperation({ operationType: operation, correlationId: "receipt-manual:" + draftId,
    sourceEventId: event.type==="serialStart" ? "receipt-serial-start:"+draftId : "receipt-manual:" + manualHash([event.scope,event.type,event.barcode,event.key,event.fingerprint]),
    snapshot: {...event,occurredAt:new Date().toISOString()} });
}
async function readContext(draftId: string) {
  const receipts = await readReceiptJournal(draftId,true);
  const targets = receiptOnSaleTargets(draftId,receipts).filter(t=>t.quantity > 0);
  const months = new Set(receipts.map(r=>(r.result_snapshot as {cycleMonth?:string})?.cycleMonth).filter((month):month is string=>!!month));
  const scope = receiptScope(draftId,targets);
  const db = await monthlyDb();
  const started=await db.from("commerce_operation_runs").select("input_snapshot").eq("source_event_id","receipt-serial-start:"+draftId).maybeSingle();
  if(started.error)throw new Error("발주차시의 묶음 송신 기록을 읽지 못했습니다.");
  if(started.data && (started.data as {input_snapshot:ManualEvent}).input_snapshot.scope!==scope)throw new Error("자동 송신을 시작한 후 입고 대상이 변경되었습니다. 원래 묶음의 송신 기록을 확인하세요.");
  const events: (ManualEvent & SerialEvent)[] = [];
  for (let offset=0;;offset+=400) {
    const {data,error} = await db.from("commerce_operation_runs").select("input_snapshot")
      .eq("operation_type",operation).eq("correlation_id","receipt-manual:" + draftId)
      .eq("status","SUCCEEDED").eq("input_snapshot->>scope",scope).order("source_event_id").range(offset,offset+399);
    if (error || !Array.isArray(data)) throw new Error("수동 송신 기록을 읽지 못했습니다.");
    events.push(...(data ?? []).map(r=>r.input_snapshot as ManualEvent));
    if (!data || data.length < 400) break;
  }
  return {scope,events,months,codes:targets.map(t=>t.barcode)};
}
export async function manualSaleBarcodes(draftId: string) {
  const c=await readContext(draftId);
  const current=c.events.some(e=>e.type==="serialStart" && e.version===2) && c.months.size===1 ? await loadMonthlyPriceStatus([...c.months][0],draftId):null;
  const p=manualProgress(c.scope,c.codes,c.events,current?.items??[],!!current?.run);
  if(p.verifiedFlow){
    if(!p.saleReady)return new Set<string>();
    const run=c.events.find(e=>e.type==="serialStart" && e.version===2)!;
    const {readReceiptClearance}=await import("./receiptUniverseStore");
    const proof=await readReceiptClearance(run.universeId??"",c.scope);
    const outcomes=confirmedReceiptRows(c.events);
    return new Set(c.codes.filter(code=>{
      const keys=proof.owners[code]??[];
      return keys.length && keys.every(k=>p.applicableStock.includes(k) && proof.links.some(l=>l.key===k) &&
        proof.links.filter(l=>l.key===k).every(l=>outcomes.get("parent|"+l.id)==="success" && (!p.applicableOptions.includes(k)||outcomes.get("options|"+l.id)==="success")));
    }));
  }
  return new Set(p.saleReady ? c.codes.filter(code=>c.events.some(e=>e.type==="saved" && e.barcode===code)) : []);
}
export async function readSubmittedReceiptRows(draftId:string) {
  return confirmedReceiptRows((await readContext(draftId)).events);
}
export async function confirmedManualSale(draftId: string, key: string, codes: string[]) {
  const c = await readContext(draftId);
  const p = manualProgress(c.scope,c.codes,c.events,[],false);
  return p.priceStorageReady && !!codes.length && codes.every(code=>c.codes.includes(code) && c.events.some(e=>e.type==="saved" && e.barcode===code && e.key===key));
}
export async function readManualRun(id: unknown, month: unknown) {
  const draftId = purchaseRunDraftId(id), cycle = monthlyMonth(month);
  const [c,prices] = await Promise.all([readContext(draftId),loadMonthlyPriceStatus(cycle,draftId)]);
  if (c.codes.length && (c.months.size !== 1 || !c.months.has(cycle))) throw new Error("선택한 차시와 입고월이 다릅니다.");
  const progress = manualProgress(c.scope,c.codes,c.events,prices.items,!!prices.run);
  const serialActive=c.events.some(e=>e.type==="serialStart");
  const plan=c.events.find(e=>e.type==="serialPlan" && e.plan?.stage===progress.next)?.plan;
  if(plan && plan.stageHash!==progress.nextHash)throw new Error("송신 도중 대상이 변경되었습니다. 기존 묶음의 접수 내역을 확인하세요.");
  const serial=plan?{...serialCursor(plan,c.events),total:plan.rows.length,fingerprint:plan.fingerprint}:null;
  const serialHistory=c.events.flatMap(e=>{
    if(!e.plan)return [];
    const {sent,failed}=serialCursor(e.plan,c.events);
    return [{stage:e.plan.stage,total:e.plan.rows.length,sent,failed}];
  });
  const marketRows=progress.verifiedFlow ? c.events.find(e=>e.plan?.stage==="parent" && e.plan.stageHash===progress.stockHash)?.plan?.rows??[]:[];
  const checks=new Map(c.events.flatMap(e=>e.marketCheck?.priceHash===progress.priceHash?[[e.marketCheck.id,e.marketCheck] as const]:[]));
  const verified=marketRows.filter(r=>checks.get(r.id)?.reason===null).length;
  const pending=marketRows.filter(r=>r.mall==="SMALL_00069" && !checks.has(r.id));
  const markets={total:marketRows.length,verified,pending:pending.length,next:pending[0]?.id,
    unresolved:marketRows.filter(r=>r.mall!=="SMALL_00069" || !!checks.get(r.id)?.reason).length};
  const legacy=c.events.some(e=>!["serialStart","serialPermit","serialResult","serialPlan"].includes(e.type)) && !progress.verifiedFlow;
  const originalFlow=!progress.verifiedFlow && (legacy||serialActive||prices.items.some(i=>!!i.transmission));
  const ledgerDone = !progress.done && originalFlow && !serialActive &&
    await (await import("./receiptUniverseRemainingStore")).ledgerCloseConfirmed(draftId,cycle,c.scope);
  return {...progress,done:progress.done || ledgerDone,serialActive,serial,serialHistory,markets,...receiptWorkflowMode(progress.verifiedFlow,originalFlow,process.env.RECEIPT_VERIFIED_LIVE_ENABLED==="1"),
    codes:c.codes, priorTransmission:!serialActive && prices.items.some(i=>!!i.transmission),runId:prices.run?.id};
}
export async function verifyNextReceiptMarket(draftId:string,month:string){
  const p=await readManualRun(draftId,month);
  if(!p.verifiedFlow || p.next!=="complete")throw Error("원래 송신 결과를 먼저 확인하세요.");
  const c=await readContext(draftId);
  const parent=c.events.find(e=>e.plan?.stage==="parent" && e.plan.stageHash===p.stockHash)?.plan;
  const row=parent?.rows.find(r=>r.id===p.markets.next);
  if(!row){
    if(!p.prices.held.length && !c.events.some(e=>e.type==="serialStart" && e.universeHeld) && p.markets.total && p.markets.total===p.markets.verified)await recordManualStage(draftId,month,"complete",p.priceHash,false,true);
    return {remaining:0,unresolved:p.markets.unresolved};
  }
  const {readReceiptStorefront,matchStorefront}=await import("./receiptMarketObservation");
  const matched=confirmedReceiptRows(c.events);
  const item=(await loadMonthlyPriceStatus(month,draftId)).items.find(i=>i.goods_key===row.key);
  const target=item?.plan?.targets.find(t=>t.mallKey===row.mall);
  const pack=new Set(item?.candidate.options.map(o=>o.unitsPerOrder));
  const isMulti=p.stock.optionKeys.includes(row.key);
  const required=["parent",...(isMulti?["options"]:[]),...(item?.fixed_price_codes?.length?[]:["price"])];
  let reason:string|null="정책가·판매단위 확인 필요";
  const checkedAt=new Date().toISOString();
  let evidence;
  if(required.some(stage=>matched.get(stage+"|"+row.id)!=="success"))reason="단계별 원본 송신 성공 미확인";
  else if(target && pack.size===1 && row.account && row.code){
    evidence=await readReceiptStorefront({id:row.id,key:row.key,mall:row.mall,account:row.account,code:row.code});
    const options=item?.plan?.targets.find(t=>t.kind==="BASE_PRICE")?.options??[];
    reason=matchStorefront(evidence,{base:target.target.sellPrice,pack:[...pack][0],multi:isMulti,
      options:options.map(o=>({names:[o.optionName,o.optionValue],amount:o.targetAmount}))});
  }
  await writeEvent(draftId,{scope:p.scope,type:"marketCheck",fingerprint:manualHash([p.priceHash,row.id]),marketCheck:{priceHash:p.priceHash,id:row.id,reason,checkedAt},...(evidence?{observation:evidence}:{})});
  return {remaining:p.markets.pending-1,unresolved:p.markets.unresolved+Number(!!reason)};
}
export async function manualStockStep(draftId: string, scope: string, barcode: string) {
  const c = await readContext(draftId);
  if (scope!==c.scope || !c.codes.includes(barcode)) throw new Error("입고 대상이 변경되었습니다. 새로고침해 주세요.");
  if (c.events.some(e=>e.type==="parent" || e.type==="externalComplete")) throw new Error("판매중 송신을 이미 기록한 차시입니다.");
  const stockState=(await readReceiptOnSaleStatus(draftId,true)).find(r=>r.barcode===barcode);
  if (!stockState?.canStart && !stockState?.canRecheck) throw new Error(stockState?.message || "입고 재고와 이전 접수를 확인하세요.");
  const identity = await requireProductMasterInventoryIdentity(barcode,"warehouseLocation");
  if (identity.barcode!==barcode || !identity.productKind || (identity.productKind === "SINGLE" && !identity.modelNo)) throw new Error("상품 마스터의 위치와 모델을 확인하세요.");
  const productKind = identity.productKind;
  const {plan} = await resolveShoplingStockItem({barcode,desiredStatus:"ON_SALE",productKind:identity.productKind},undefined,true);
  let active = plan.steps.filter(s=>s.initialParent!=="E");
  const run=c.events.find(e=>e.type==="serialStart" && e.version===2);
  if(run){
    const {readReceiptClearance}=await import("./receiptUniverseStore");
    const proof=await readReceiptClearance(run.universeId??"",scope);
    const expected=(proof.owners[barcode]??[]).filter(k=>proof.keys.includes(k));
    const unexplained=active.some(s=>!proof.retired.includes(s.goodsKey) && !proof.unusedMarketKeys?.includes(s.goodsKey) && !(proof.owners[barcode]??[]).includes(s.goodsKey));
    active=active.filter(s=>proof.keys.includes(s.goodsKey));
    if(unexplained || !active.length || manualHash(active.map(s=>s.goodsKey).sort())!==manualHash(expected))
      throw Error("이 B코드에 연결된 전체 상품번호가 실입고 대조 결과와 달라 저장을 보류했습니다.");
  }
  const products = active.map(s=>({key:s.goodsKey,multi:planShoplingGoodsKeyTransmission(productKind,{goodsKey:s.goodsKey,optionCount:s.optionCount}).transmissionKind==="OPTION_SEND"})).sort((a,b)=>a.key.localeCompare(b.key));
  const previous = c.events.find(e=>e.type==="indexed" && e.barcode===barcode);
  if (previous && manualHash(previous.products)!==manualHash(products)) throw new Error("상품 연결이 변경되었습니다. 기존 전송 목록을 확인하세요.");
  if (!previous) await writeEvent(draftId,{type:"indexed",scope,barcode,products});
  const step = active.find(s=>!c.events.some(e=>e.type==="saved" && e.barcode===barcode && e.key===s.goodsKey));
  if (!step) return {more:false};
  const desiredStatus = "ON_SALE" as const;
  const validateIdentity = (rows: Awaited<ReturnType<typeof readShoplingStockVariants>>) => {
    if (identity.catalogBarcode && identity.catalogBarcode!==barcode && identity.productKind==="OPTION") {
      const norm=(s:string)=>s.normalize("NFKC").trim().replace(/\s*:\s*/g,":").toLowerCase();
      const matches=rows.filter(r=>r.partnerOptionCode===barcode);
      const selected=matches.length===1 && matches[0].selection.length===1 ? matches[0].selection[0] : null;
      if (!selected || !identity.optionName || ![selected.value,selected.title+":"+selected.value].map(norm).includes(norm(identity.optionName))) throw new Error("현재 창고 위치와 샵플링 옵션명이 다릅니다.");
    }
  };
  if (step.applyOption) await applyShoplingOptionStatus({barcode,goodsKeys:[step.goodsKey],desiredStatus,
    validateBeforeWrite:rows=>{validateIdentity(rows);validateStockProductStep(step,rows,"BEFORE");}});
  await applyShoplingProductStatus({barcode,goodsKey:step.goodsKey,desiredStatus,
    validateBeforeWrite:rows=>{validateIdentity(rows);validateStockProductStep(step,rows,"OPTIONS_APPLIED");}});
  validateStockProductStep(step,await readShoplingStockVariants([step.goodsKey]),"COMPLETE");
  await writeEvent(draftId,{type:"saved",scope,barcode,key:step.goodsKey});
  return {more:active.some(s=>s!==step && !c.events.some(e=>e.type==="saved" && e.barcode===barcode && e.key===s.goodsKey))};
}
export async function recordManualStage(draftId: string, month: string, action: string, fingerprint: string, reviewed: boolean, serial = false) {
  const p = await readManualRun(draftId,month);
  if(p.workflowVersion===2 && !serial)throw Error("이 차시는 원래 송신 결과와 실제 마켓 반영을 대조한 뒤 마감합니다.");
  if (p.serialActive && !serial && action!=="complete")throw new Error("자동 송신 중인 차시입니다. 묶음 결과를 먼저 확인하세요.");
  if (action==="externalComplete") {
    if (!reviewed || !p.priorTransmission || !p.externalReady || fingerprint!==p.externalHash) throw new Error("이 차시의 가격 저장·재조회와 기존 작업표의 송신 결과를 확인하세요.");
  } else {
    const hash = p.nextHash;
    if (action==="complete" && p.prices.held.length && !reviewed) throw new Error("가격 보류 대상의 처리 결과를 확인하세요.");
    if (p.next!==action || fingerprint!==hash) throw new Error("처리 순서 또는 송신 대상이 변경되었습니다. 최신 결과를 확인하세요.");
  }
  await writeEvent(draftId,{scope:p.scope,type:action,fingerprint});
}
export async function serialReceiptStep(draftId:string,month:string,input:{action:string;scope:string;stage?:string;stageHash?:string;rows?:MarketLink[];token?:string;owner?:string;receipt?:SerialReceipt;clearanceId?:string}){
  const p=await readManualRun(draftId,month);
  if(p.scope!==input.scope || p.done || !p.codes.length || p.priorTransmission)throw new Error("이 차시는 새 자동 송신 대상이 아닙니다.");
  if(input.action==="serialStart"){
    if(p.serialActive)return {ok:true};
    if(p.workflowVersion===2){
      if(!p.liveEnabled || !input.clearanceId)throw Error("실입고 전체 대조와 소량 운영 검증이 필요합니다.");
      const {readReceiptClearance}=await import("./receiptUniverseStore");
      const proof=await readReceiptClearance(input.clearanceId,p.scope);
      const {loadMonthlyPriceSources}=await import("./monthlyPriceSource");
      if((await loadMonthlyPriceSources(month,draftId)).sourceHash!==proof.sourceHash || Date.now()-Date.parse(proof.checkedAt)>86400000)throw Error("입고 원가 또는 상품 연결을 다시 대조하세요.");
      const eligibleCodes=Object.keys(proof.owners).filter(code=>proof.owners[code].some(k=>proof.keys.includes(k)));
      await writeEvent(draftId,{type:"serialStart",scope:p.scope,version:2,universeId:input.clearanceId,retired:proof.retired,eligible:proof.keys,eligibleCodes,universeHeld:proof.blockers});
    }else await writeEvent(draftId,{type:"serialStart",scope:p.scope});
    return {ok:true};
  }
  if(!p.serialActive || !p.next || p.next==="complete" || p.next!==input.stage || p.nextHash!==input.stageHash)throw new Error("송신 단계가 변경되었습니다. 현재 결과를 확인하세요.");
  const log=(e:SerialEvent)=>writeEvent(draftId,{scope:p.scope,...e});
  if(input.action==="serialPlan"){
    if(!p.serial){
      const scopeGroups=p.next==="parent" || p.next==="options"?[{keys:p.next==="parent"?p.applicableStock:p.applicableOptions,malls:[]}]:p.prices.groups;
      const {active:receivedRows,unusedOnly}=receiptLinkScope(input.rows??[]);
      if(unusedOnly.size) {
        const {readReceiptMarkets}=await import("./receiptUniverseMarkets");
        const {shoplingReadConfigFromEnv}=await import("./shopling/shoplingReadClient");
        const config=shoplingReadConfigFromEnv(process.env);
        for(const key of unusedOnly) {
          if(!scopeGroups.some(g=>g.keys.includes(key)) || !receiptLinkScope(await readReceiptMarkets(config,[key])).unusedOnly.has(key))
            throw Error("운영 제외 상품의 다른 마켓 연동을 다시 확인하세요.");
        }
      }
      const groups=scopeGroups.filter(g=>!g.malls.length || g.malls.some(receiptMarketInUse))
        .map(g=>({keys:g.keys.filter(k=>g.malls.length || !unusedOnly.has(k)),malls:g.malls.filter(receiptMarketInUse)}));
      let plannedRows=receivedRows;
      if(p.verifiedFlow && p.next==="price"){
        const {items}=await loadMonthlyPriceStatus(month,draftId);
        const amounts=new Map(items.filter(i=>i.state==="VERIFIED").flatMap(i=>(i.plan?.targets??[]).filter(t=>t.mallKey).map(t=>[i.goods_key+"|"+t.mallKey,t.target.sellPrice] as const)));
        plannedRows=receivedRows.map(r=>({...r,expectedPrice:amounts.get(r.key+"|"+r.mall)}));
      }
      if(p.verifiedFlow){
        const {events}=await readContext(draftId);
        const {readReceiptClearance}=await import("./receiptUniverseStore");
        const proof=await readReceiptClearance(events.find(e=>e.type==="serialStart")?.universeId??"",p.scope);
        const links=new Map(proof.links.map(l=>[l.id,l]));
        plannedRows=plannedRows.map(r=>{
          const link=links.get(r.id);
          if(!link || link.key!==r.key || link.mall!==r.mall || !link.code)throw Error("상품·마켓 계정의 원래 연동 정보를 확인하세요.");
          return {...r,account:link.account,code:link.code};
        });
      }
      const plan=planMarketRows(p.next,p.nextHash,groups,plannedRows,p.verifiedFlow?2:undefined);
      if(p.verifiedFlow && p.next==="price" && plan.rows.some(r=>!r.expectedPrice || r.expectedPrice<=0))throw Error("마켓·상품별 검증된 정책가가 필요합니다.");
      if(p.verifiedFlow && p.next==="parent"){
        const {events}=await readContext(draftId);
        const started=events.find(e=>e.type==="serialStart");
        const {readReceiptClearance,accountScopeHash}=await import("./receiptUniverseStore");
        const proof=await readReceiptClearance(started?.universeId??"",p.scope);
        if(manualHash(proof.keys)!==manualHash([...p.stock.keys].sort()) || accountScopeHash(plan.rows)!==accountScopeHash(proof.links.filter(l=>receiptMarketInUse(l.mall) && p.applicableStock.includes(l.key))))throw Error("전수 대조와 A21의 상품 또는 마켓 연동번호가 달라 송신을 보류했습니다.");
      }
      if (p.next !== "parent") {
        const { events } = await readContext(draftId);
        const parent = events.find(e => e.plan?.stage === "parent" && e.plan.stageHash === p.stockHash)?.plan;
        assertStageLinks(plan, parent, groups);
      }
      if(p.next==="pricedOptions"){
        const c=await readContext(draftId);
        const original=c.events.find(e=>e.plan?.stage==="price")?.plan;
        if(!original || manualHash(original.rows)!==manualHash(plan.rows))throw new Error("가격 송신 이후 마켓 연결이 달라져 옵션 송신을 보류했습니다.");
      }
      await log({type:"serialPlan",fingerprint:manualHash([p.next,p.nextHash]),plan});
    }
    return {ok:true};
  }
  const cursor=p.serial;
  if(!cursor)throw new Error("묶음 대상 조회가 필요합니다.");
  if(input.action==="serialAdvance" && !cursor.batch){
    await recordManualStage(draftId,month,p.next,p.nextHash,false,true);
    return {ok:true};
  }
  if(!cursor.batch || cursor.batch.token!==input.token || !/^[0-9a-f-]{36}$/.test(input.owner || ""))throw new Error("현재 묶음과 실행 정보가 다릅니다.");
  if(input.action==="serialPermit"){
    if(!cursor.owner && cursor.batch.rows.some(r=>!receiptMarketInUse(r.mall))) throw Error(unusedReceiptMarketReason+" · 송신 전 대조 필요");
    if(p.verifiedFlow && !cursor.owner){
      const {readReceiptMarkets}=await import("./receiptUniverseMarkets");
      const {ShoplingReadClient,shoplingReadConfigFromEnv}=await import("./shopling/shoplingReadClient");
      const config=shoplingReadConfigFromEnv(process.env), key=cursor.batch.rows[0].key;
      const [links,variants,record]=await Promise.all([readReceiptMarkets(config,[key]),
        new ShoplingReadClient(config).readProductsByIds([key],{verifyProductList:true}),loadMonthlyPriceStatus(month,draftId)]);
      if(cursor.batch.rows.some(r=>!links.some(l=>l.id===r.id && l.key===r.key && l.mall===r.mall && l.account===r.account && l.code===r.code)))throw Error("송신 직전 마켓 계정·상품번호가 달라졌습니다.");
      const item=record.items.find(i=>i.goods_key===key);
      const expected=item?.plan?.targets.find(t=>t.kind==="BASE_PRICE")?.options??[];
      if(!item || !variants.length || !item.candidate.options.length || item.candidate.options.some(o=>{
        const match=variants.filter(v=>String(v.goods_key)===key && String(v.optId)===o.optionId && String(v.optPtnOptCd)===o.barcode);
        if(match.length!==1 || match[0].sale_status!=="B" || match[0].optStatus!=="B")return true;
        const amount=expected.find(t=>t.optionId===o.optionId)?.targetAmount;
        return !item.fixed_price_codes?.length && (item.state!=="VERIFIED" || amount===undefined || !/^-?\d+$/.test(String(match[0].optAmt)) || Number(match[0].optAmt)!==amount);
      }))throw Error("송신 직전 상품·입고 옵션 판매상태 또는 추가금이 검증한 정책과 다릅니다.");
    }
    if(!cursor.owner)await log({type:"serialPermit",fingerprint:input.token,token:input.token,owner:input.owner});
    const current=(await readManualRun(draftId,month)).serial;
    if(current?.batch?.token!==input.token || current?.owner!==input.owner)throw new Error("이 묶음은 원래 실행한 브라우저에서 이어가세요.");
    return {ok:true,fresh:!cursor.owner};
  }
  if(input.action==="serialResult" && cursor.owner===input.owner && input.receipt){
    validateBatchReceipt(cursor.batch,input.receipt);
    await log({type:"serialResult",fingerprint:input.token,token:input.token,receipt:input.receipt});
    return {ok:true};
  }
  throw new Error("묶음의 원래 전송 결과를 확인하세요.");
}
