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
  const targets = new Map<string, Set<string>>();
  for (const group of groups) {
    for (const key of group.keys) {
      if (targets.has(key)) throw new Error("가격 계획에 중복된 상품번호가 있습니다.");
      targets.set(key, new Set(group.malls));
    }
  }
  const seen = new Map<string, Set<string>>(), ids = new Set<string>();
  if (!targets.size || !Array.isArray(raw)) throw new Error("묶음 대상을 확인하세요.");
  const rows: MarketLink[] = [];
  for (const r of raw) {
    if (!r || !/^\d+$/.test(r.id) || !targets.has(r.key) || typeof r.mall !== "string" || !r.mall || typeof r.label!=="string" || !r.label || ids.has(r.id)) throw new Error("상품연동번호 또는 쇼핑몰 연결이 중복되거나 일치하지 않습니다.");
    ids.add(r.id);
    const allowed = targets.get(r.key)!;
    if (!allowed.size || allowed.has(r.mall)) {
      rows.push({id:r.id,key:r.key,mall:r.mall,label:r.label});
      const markets = seen.get(r.key) ?? new Set<string>();
      markets.add(r.mall);
      seen.set(r.key, markets);
    }
  }
  for (const [key, required] of targets) {
    const found = seen.get(key);
    if (!found) throw new Error("조회되지 않은 상품번호 " + key + "의 송신을 보류했습니다.");
    const missing = [...required].filter(mall => !found.has(mall));
    if (missing.length) throw new Error(key + "의 가격 계획에서 지정한 쇼핑몰이 조회 결과에 누락됐습니다. " + missing.join(", "));
  }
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
export function assertStageLinks(plan: SerialPlan, parent: SerialPlan | undefined, groups: {keys:string[]; malls:string[]}[]) {
  if (!parent || parent.stage !== "parent") throw new Error("원래 판매중 송신의 마켓 연결 목록을 확인하세요.");
  const expected = planMarketRows(plan.stage, plan.stageHash, groups, parent.rows.filter(row => groups.some(group => group.keys.includes(row.key))));
  if (expected.fingerprint !== plan.fingerprint) {
    throw new Error("판매중 송신 때 확인한 마켓 계정이 누락되거나 변경되었습니다. 원래 연동번호를 확인하세요.");
  }
}
export function serialCursor(plan: SerialPlan, events: SerialEvent[]) {
  if (!plan.rows.length) throw new Error("대상 마켓에 연결된 상품번호가 없어 송신을 보류했습니다.");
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
