import { createHash } from "node:crypto";
import { readSeoPages } from "./seoStoragePages";
import type { createSupabaseAdminClient } from "./supabase/admin";
import { storeInventoryOperation } from "./inventoryStockControl";
import { readReceiptMarkets, type ReceiptMarket } from "./receiptUniverseMarkets";
import { shoplingReadConfigFromEnv } from "./shopling/shoplingReadClient";
import { getMarketsForProductGroup, receiptMarketAccounts } from "./productGroupMarketRegistry";
import { receiptCycleRunId } from "./receiptSeoCycle";
import type { ReceiptSeoResult } from "./receiptSeoPortfolio";

type Db = NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;
const operation = "RECEIPT_SEO_ROTATION_ENROLLED";
const correlation = (owner:string,draft:string) => "receipt-seo-rotation:"+owner+":"+draft;
const id = (run:string,key:string) => "receipt-seo-member:"+run+":"+key;
type Membership = {owner:string;draftId:string;itemId:string;runId:string;profile:string;goodsKey:string;links:ReceiptMarket[];barcodes:string[]};

function validAccounts(g:Membership) {
  const expected = getMarketsForProductGroup(g.profile);
  return expected.length > 0 && g.links.length === expected.length && new Set(g.links.map(l=>l.id)).size === expected.length &&
    expected.every(account => g.links.filter(l => l.key === g.goodsKey && /^\d+$/.test(l.id) && l.code?.trim() && l.mall===account.mallKey &&
      receiptMarketAccounts(l.mall,l.account).some(a=>a.productGroup===g.profile && a.accountIdLabel===account.accountIdLabel)).length===1);
}
function fingerprint(m:Membership) {
  return createHash("sha256").update(JSON.stringify([1,m.owner,m.draftId,m.itemId,m.runId,m.profile,m.goodsKey,
    [...m.barcodes].sort(),m.links.map(l=>[l.id,l.key,l.mall,l.account,l.code]).sort((a,b)=>a[0].localeCompare(b[0]))])).digest("hex");
}

function validateMembers(rows:Record<string, unknown>[], owner:string, draftId?:string) {
  const result: Membership[] = [];
  for(const r of rows) {
    const m=r.input_snapshot as Membership & {fingerprint:string};
    if(!m || !m.draftId || m.owner!==owner || (draftId && m.draftId!==draftId) ||
      r.correlation_id!==correlation(owner,m.draftId) || m.runId!==receiptCycleRunId(owner,m.draftId,m.itemId) ||
      !Array.isArray(m.links) || !Array.isArray(m.barcodes) || !m.barcodes.length || !validAccounts(m) ||
      r.source_event_id!==id(m.runId,m.goodsKey) || m.fingerprint!==fingerprint(m)) throw Error("SEO 물갈이 편입 기록이 원본과 다릅니다.");
    result.push(m);
  }
  return result;
}

const fields = "id,source_event_id,correlation_id,input_snapshot";
export async function readReceiptRoundMembers(db:Db,owner:string,draftId:string) {
  const rows=await readSeoPages(()=>db.from("commerce_operation_runs").select(fields)
    .eq("correlation_id",correlation(owner,draftId)).eq("operation_type",operation).eq("status","SUCCEEDED"),"id");
  return validateMembers(rows,owner,draftId);
}

export async function receiptRotationPortfolio(db:Db,owner:string,page:number) {
  const size=30;
  const {data,error,count}=await db.from("commerce_operation_runs").select(fields,{count:"exact"})
    .eq("input_snapshot->>owner",owner).eq("operation_type",operation).eq("status","SUCCEEDED")
    .order("started_at",{ascending:false}).order("id").range(page*size,page*size+size-1);
  if(error || !Array.isArray(data) || count===null) throw Error("입고 회차별 물갈이 상품 조회 실패");
  return {total:count, page, size, members:validateMembers(data,owner).map(m=>({
    draft:m.draftId,profile:m.profile,goodsKey:m.goodsKey,barcodes:m.barcodes,
    links:m.links.map(l=>[l.mall,l.account,l.code].join(" · "))
  }))};
}

export async function readReceiptRoundMembership(db:Db,owner:string,draftId:string) {
  const members = await readReceiptRoundMembers(db,owner,draftId);
  const result = new Map<string,string[]>();
  for (const m of members) result.set(m.runId,[...(result.get(m.runId) ?? []),m.goodsKey]);
  return result;
}

export async function recordReceiptRoundMembership(owner:string,draftId:string,rows:ReceiptSeoResult[],after="") {
  const candidates = new Map<string,Membership>();
  for(const row of rows) for(const g of row.groups ?? []) {
    if(!g.sent || g.enrolled || row.draftId!==draftId || row.runId!==receiptCycleRunId(owner,draftId,row.itemId)) continue;
    const m=candidates.get(g.goodsKey)??{owner,draftId,itemId:row.itemId,runId:row.runId,profile:g.profile,goodsKey:g.goodsKey,links:[],barcodes:[]};
    if(m.itemId!==row.itemId || m.profile!==g.profile) throw Error("여러 등록회차에 같은 상품코드가 있습니다.");
    m.barcodes.push(row.barcode);candidates.set(g.goodsKey,m);
  }
  const pending=[...candidates.values()].filter(m=>m.goodsKey>after).sort((a,b)=>a.goodsKey.localeCompare(b.goodsKey));
  const batch=pending.slice(0,6);
  if(!batch.length) return {recorded:0,waiting:0,remaining:0};
  const current=await readReceiptMarkets(shoplingReadConfigFromEnv(process.env),batch.map(m=>m.goodsKey));
  const written:Membership[]=[];
  for(const m of batch) {
    m.links=current.filter(l=>l.key===m.goodsKey && receiptMarketAccounts(l.mall,l.account).some(a=>a.productGroup===m.profile));
    if(!validAccounts(m))continue;
    await storeInventoryOperation({operationType:operation,sourceEventId:id(m.runId,m.goodsKey),correlationId:correlation(owner,draftId),
      snapshot:{...m,fingerprint:fingerprint(m)}});
    written.push(m);
  }
  if (written.length) {
    const original=await readReceiptRoundMembers(await (await import("./monthlyPriceStore")).monthlyDb(),owner,draftId);
    if(written.some(m=>!original.some(o=>o.goodsKey===m.goodsKey && fingerprint(o)===fingerprint(m)))) throw Error("저장된 물갈이 상품번호·계정 대조 필요");
  }
  return {recorded:written.length,waiting:batch.length-written.length,remaining:pending.length-batch.length,after:batch.at(-1)!.goodsKey};
}
