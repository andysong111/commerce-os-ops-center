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

const operation = "RECEIPT_MANUAL_TRANSMISSION";
async function writeEvent(draftId: string, event: ManualEvent) {
  await storeInventoryOperation({ operationType: operation, correlationId: "receipt-manual:" + draftId,
    sourceEventId: "receipt-manual:" + manualHash([event.scope,event.type,event.barcode,event.key,event.fingerprint]),
    snapshot: {...event,occurredAt:new Date().toISOString()} });
}
async function readContext(draftId: string) {
  const receipts = await readReceiptJournal(draftId,true);
  const targets = receiptOnSaleTargets(draftId,receipts).filter(t=>t.quantity > 0);
  const months = new Set(receipts.map(r=>(r.result_snapshot as {cycleMonth?:string})?.cycleMonth).filter(Boolean));
  const scope = receiptScope(draftId,targets);
  const db = await monthlyDb();
  const events: ManualEvent[] = [];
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
  return {...manualProgress(c.scope,c.codes,c.events,prices.items,!!prices.run),
    codes:c.codes, priorTransmission:prices.items.some(i=>!!i.transmission),runId:prices.run?.id};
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
export async function recordManualStage(draftId: string, month: string, action: string, fingerprint: string, reviewed: boolean) {
  const p = await readManualRun(draftId,month);
  if (action==="externalComplete") {
    if (!reviewed || !p.priorTransmission || !p.codes.length || fingerprint!==p.externalHash) throw new Error("기존 작업표와 이 차시의 입고 대상을 확인하세요.");
  } else {
    const hash = p.nextHash;
    if (action==="complete" && p.prices.held.length && !reviewed) throw new Error("가격 보류 대상의 처리 결과를 확인하세요.");
    if (p.next!==action || fingerprint!==hash) throw new Error("처리 순서 또는 송신 대상이 변경되었습니다. 최신 결과를 확인하세요.");
  }
  await writeEvent(draftId,{scope:p.scope,type:action,fingerprint});
}
