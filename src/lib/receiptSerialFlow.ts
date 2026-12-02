import { manualHash, type ManualStage } from "./receiptManualFlow.ts";

export type SerialStage = Exclude<ManualStage, "complete">;
export type MarketLink = { id: string; key: string; mall: string; label: string };
export type SerialPlan = { stage: SerialStage; stageHash: string; fingerprint: string; rows: MarketLink[] };
export type SerialReceipt = { token: string; popup: number; frame: number; rows: { id: string; outcome: "success" | "failure" }[] };
export type SerialEvent = { type: string; fingerprint?: string; plan?: SerialPlan; token?: string; owner?: string; receipt?: SerialReceipt };
export const SERIAL_SIZE = 200;
export function stageBatch(plan: SerialPlan, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % SERIAL_SIZE) throw new Error("묶음 위치가 올바르지 않습니다.");
  const rows = plan.rows.slice(offset, offset + SERIAL_SIZE);
  const token = manualHash([plan.fingerprint,offset,rows]);
  return { token, rows, offset };
}
export function planMarketRows(stage: SerialStage, stageHash: string, groups: {keys:string[]; malls:string[]}[], raw: MarketLink[]): SerialPlan {
  const targets = new Map(groups.flatMap(g => g.keys.map(k => [k, g.malls] as const)));
  const seenKeys = new Set<string>(), ids = new Set<string>();
  if (!targets.size || !Array.isArray(raw)) throw new Error("묶음 대상을 확인하세요.");
  const rows: MarketLink[] = [];
  for (const r of raw) {
    if (!r || !/^\d+$/.test(r.id) || !targets.has(r.key) || typeof r.mall !== "string" || !r.mall || typeof r.label!=="string" || !r.label || ids.has(r.id)) throw new Error("상품연동번호 또는 쇼핑몰 연결이 중복되거나 일치하지 않습니다.");
    ids.add(r.id); seenKeys.add(r.key);
    const allowed = targets.get(r.key)!;
    if (!allowed.length || allowed.includes(r.mall)) rows.push({id:r.id,key:r.key,mall:r.mall,label:r.label});
  }
  if (targets.size !== seenKeys.size) throw new Error("조회되지 않은 상품번호가 있어 송신을 보류했습니다.");
  rows.sort((a,b)=>a.id.localeCompare(b.id,"en"));
  return {stage, stageHash, rows, fingerprint:manualHash(["receipt-serial-200-v1",stage,stageHash,rows])};
}
export function validateBatchReceipt(batch: ReturnType<typeof stageBatch>, r: SerialReceipt) {
  if (!r || r.token !== batch.token || !Number.isSafeInteger(r.popup) || r.popup<=0 || !Number.isSafeInteger(r.frame) || r.frame<0 ||
    !Array.isArray(r.rows) || r.rows.length!==batch.rows.length || !r.rows.length) throw new Error("원래 송신 결과창에서 전체 묶음 종료를 확인해야 합니다.");
  const ids = new Set(batch.rows.map(row=>row.id));
  for(const row of r.rows) {
    if (!ids.delete(row.id) || !["success","failure"].includes(row.outcome)) throw new Error("송신 결과의 상품연동번호 또는 처리 결과가 일치하지 않습니다.");
  }
}
export function serialCursor(plan: SerialPlan, events: SerialEvent[]) {
  let sent=0, failed=0;
  while(sent<plan.rows.length){
    const batch=stageBatch(plan,sent);
    const receipt=events.find(e=>e.type==="serialResult" && e.token===batch.token)?.receipt;
    if(!receipt)return {sent,failed,batch,owner:events.find(e=>e.type==="serialPermit" && e.token===batch.token)?.owner};
    validateBatchReceipt(batch,receipt);
    failed+=receipt.rows.filter(r=>r.outcome==="failure").length;sent+=batch.rows.length;
  }
  return {sent,failed,batch:null,owner:undefined};
}
