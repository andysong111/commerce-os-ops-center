import { monthlyDb, loadMonthlyPriceStatus } from "./monthlyPriceStore";
import { monthlyMonth, purchaseRunDraftId } from "./monthlyPriceCore";
import { readReceiptJournal, readReceiptOnSaleStatus } from "./receiptOnSaleStore";
import { receiptOnSaleTargets } from "./receiptOnSaleCore";
import { storeInventoryOperation } from "./inventoryStockControl";
import { manualHash, manualProgress, receiptScope, type ManualEvent } from "./receiptManualFlow";
import { resolveShoplingStockItem } from "./shopling/shoplingStockBatchService";
import { validateStockProductStep } from "./shopling/shoplingStockBatchPlan";
import { planShoplingGoodsKeyTransmission } from "./shopling/shoplingGoodsKeyTransmission";
import { applyShoplingOptionStatus, readShoplingStockVariants } from "./shopling/shoplingOptionStatus";
import { applyShoplingProductStatus } from "./shopling/shoplingProductStatus";
import { requireProductMasterInventoryIdentity } from "./productMasterInventoryIdentity";

import { assertStageLinks, planMarketRows, serialCursor, validateBatchReceipt, type MarketLink, type SerialEvent, type SerialReceipt } from "./receiptSerialFlow";

const operation = "RECEIPT_MANUAL_TRANSMISSION";
async function writeEvent(draftId: string, event: ManualEvent & SerialEvent) {
  return storeInventoryOperation({ operationType: operation, correlationId: "receipt-manual:" + draftId,
    sourceEventId: event.type==="serialStart" ? "receipt-serial-start:"+draftId : "receipt-manual:" + manualHash([event.scope,event.type,event.barcode,event.key,event.fingerprint]),
    snapshot: {...event,occurredAt:new Date().toISOString()} });
}
async function readContext(draftId: string) {
  const receipts = await readReceiptJournal(draftId,true);
  const targets = receiptOnSaleTargets(draftId,receipts).filter(t=>t.quantity > 0);
  const months = new Set(receipts.map(r=>(r.result_snapshot as {cycleMonth?:string})?.cycleMonth).filter(Boolean));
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
  const p=manualProgress(c.scope,c.codes,c.events,[],false);
  return new Set(p.saleReady ? c.codes.filter(code=>c.events.some(e=>e.type==="saved" && e.barcode===code)) : []);
}
export async function confirmedManualSale(draftId: string, key: string, codes: string[]) {
  const c = await readContext(draftId);
  const p = manualProgress(c.scope,c.codes,c.events,[],false);
  return p.saleReady && !!codes.length && codes.every(code=>c.codes.includes(code) && c.events.some(e=>e.type==="saved" && e.barcode===code && e.key===key));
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
  return {...progress,serialActive,serial,serialHistory,
    codes:c.codes, priorTransmission:!serialActive && prices.items.some(i=>!!i.transmission),runId:prices.run?.id};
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
  const active = plan.steps.filter(s=>s.initialParent!=="E");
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
export async function serialReceiptStep(draftId:string,month:string,input:{action:string;scope:string;stage?:string;stageHash?:string;rows?:MarketLink[];token?:string;owner?:string;receipt?:SerialReceipt}){
  const p=await readManualRun(draftId,month);
  if(p.scope!==input.scope || p.done || !p.codes.length || p.priorTransmission)throw new Error("이 차시는 새 자동 송신 대상이 아닙니다.");
  if(input.action==="serialStart"){
    await writeEvent(draftId,{type:"serialStart",scope:p.scope});
    return {ok:true};
  }
  if(!p.serialActive || !p.next || p.next==="complete" || p.next!==input.stage || p.nextHash!==input.stageHash)throw new Error("송신 단계가 변경되었습니다. 현재 결과를 확인하세요.");
  const log=(e:SerialEvent)=>writeEvent(draftId,{scope:p.scope,...e});
  if(input.action==="serialPlan"){
    if(!p.serial){
      const groups=p.next==="parent" || p.next==="options"?[{keys:p.next==="parent"?p.stock.keys:p.stock.optionKeys,malls:[]}]:p.prices.groups;
      const plan=planMarketRows(p.next,p.nextHash,groups,input.rows || []);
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
