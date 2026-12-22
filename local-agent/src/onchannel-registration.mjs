import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { createSupabaseRestHeaders } from "./supabase-upload.mjs";

const levels = ["cate_first","cate_second","cate_third","cate_fourth"];
const clean = s => typeof s === "string" ? s.normalize("NFKC").replace(/\s+/g,"").toLowerCase() : "";
const groupPrefixes = {wholesale1:"DM1",wholesale2:"DM2",wholesale3:"DM3",wholesale4:"DM4",retail1:"SM1",retail2:"SM2"};
const validCode = code => typeof code === "string" && /^\d{8}$/.test(code);
const terminal = r => ["sent","already_registered"].includes(r.status) && r.status === r.market_status;

export function categoryReady(current, peers) {
  const task = current.registration_review;
  if (!task || task.state !== "category_pending" || task.mall !== "SMALL_00177" ||
      task.group !== "wholesale1" || current.product_group_key !== task.group ||
      task.partner !== current.ptn_goods_cd || !/^DM1_.+/.test(task.partner) ||
      task.goodsKey !== current.goods_key || !/^[1-9]\d*$/.test(task.linkId) ||
      !/^(?:CH)?[1-9]\d{0,19}$/.test(task.marketProduct) || !terminal(current) ||
      !current.owner_id || !current.launch_item_id || !current.claim_run_id) return false;
  const batch = peers.filter(r => r.owner_id === current.owner_id &&
    r.launch_item_id === current.launch_item_id && r.model_number === current.model_number &&
    r.ptn_goods_cd?.slice(4) === task.partner.slice(4));
  return batch.length === 6 && new Set(batch.map(r => r.goods_key)).size === 6 &&
    batch.some(r => r.goods_key === current.goods_key && r.claim_run_id === current.claim_run_id) &&
    Object.entries(groupPrefixes).every(([group,prefix]) => batch.some(r =>
      r.product_group_key === group && r.ptn_goods_cd.startsWith(prefix + "_") && terminal(r)));
}

function category(row) {
  if (!row || !validCode(row.store_code)) return null;
  const parts = levels.map(k => clean(row[k]));
  while (parts.length && !parts.at(-1)) parts.pop();
  if (parts.length < 2 || parts.some(p => !p || p.length > 100 || p.includes(">"))) return null;
  return {code:row.store_code, path:parts.join(">"), parts};
}

// Rank only real codes. An exact unique path can confirm an existing category.
// Lexical matches are suggestions. The modify endpoint has no store_code field.
export function matchCategory(task, detail, catalog) {
  const review = (note, extra = {}) => ({state:"category_review",note,...extra});
  const ch = task.marketProduct.startsWith("CH") ? task.marketProduct : "CH"+task.marketProduct;
  if (detail?.prd_code !== ch || !Number.isSafeInteger(detail.id) || detail.id < 1 ||
      !clean(detail.product_nm)) return review("온채널 공급사 상품 식별 확인 필요");
  const actual = category(detail);
  const source = clean(task.path);
  if (!actual || !source || !Array.isArray(catalog) || !catalog.length)
    return review("상품의 표준 분류 또는 온채널 카테고리 목록 확인 필요");
  const rows = catalog.map(category);
  if (rows.some(r => !r) || new Set(rows.map(r => r.code)).size !== rows.length ||
    !rows.some(r => r.code === actual.code && r.path === actual.path))
    return review("온채널 분류표 형식·중복 또는 현재 카테고리 확인 필요");
  const exact = rows.filter(r => r.path === source);
  if (exact.length === 1 && actual.code === exact[0].code) {
    return {state:"category_verified",actual:actual.code, note:"온채널 분류 일치 · " + actual.path};
  }
  const parts = source.split(">");
  const title = clean(task.title);
  const ranked = rows.map(row => {
    const leaf = row.parts.at(-1);
    const score = (row.path === source ? 100 : 0) + (leaf === parts.at(-1) ? 40 : 0)
      + (leaf.length >= 2 && title.includes(leaf) ? 20 : 0)
      + row.parts.slice(0,-1).filter(v => parts.includes(v)).length * 3;
    return {code:row.code,path:row.path,score};
  }).filter(r => r.score >= 20).sort((a,b) => b.score-a.score || a.code.localeCompare(b.code)).slice(0,3);
  const best = ranked.length && ranked[0].score > (ranked[1]?.score ?? 0) ? ranked[0] : null;
  const note = "온채널 " + ch + " 현재 " + actual.code +
    (best ? " · 검토 후보 " + best.code + " " + best.path : " · 분류 후보 수동 확인") +
    " · 공개 수정 API에서 카테고리 변경 미지원";
  return review(note, {actual: actual.code, actualPath:actual.path, candidates: ranked});
}

async function supplierRead(path, key, request) {
  const response = await request("https://api.onch3.co.kr/openapi/" + path, {
    method:"GET", redirect:"error", cache:"no-store", signal:AbortSignal.timeout(12000),
    headers:{Accept:"application/json", Authorization:"Bearer " + key},
  });
  if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") || ""))
    throw Error("ONCHANNEL_READ_" + response.status);
  const body = await response.json();
  if (body?.status !== 200 || body.error || body.meta?.api_type !== "openapi" || !body.result ||
      JSON.stringify(body.result).includes(key)) throw Error("ONCHANNEL_RESPONSE");
  return body.result;
}

export async function checkSupplierCategory(current, peers, key, request = fetch) {
  if (!categoryReady(current,peers)) return null;
  if (typeof key !== "string" || !/^[\w.~-]{16,4096}$/.test(key)) throw Error("ONCHANNEL_KEY");
  const task = current.registration_review;
  // A numeric internal id cannot be guessed to be the supplier's CH code.
  if (!/^CH[1-9]\d{0,19}$/.test(task.marketProduct))
    return {state:"category_review",note:"온채널 숫자 상품번호와 공급사 CH 코드 연결 확인 필요"};
  const detail = await supplierRead("supplier/product/" + task.marketProduct,key,request);
  if (detail?.prd_code !== task.marketProduct) return {state:"category_review",note:"온채널 상품코드 불일치"};
  const catalog = await supplierRead("common/category",key,request);
  return matchCategory(task,detail,catalog);
}

// Same Windows user and supplier credential as the local OnChannel connector.
// Read the key through a private pipe only. No shell arguments, files or logs contain its value.
async function readKey() {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$path=Join-Path $env:LOCALAPPDATA 'CommerceOS\\OnChannel\\supplier.dpapi'",
    "$s=ConvertTo-SecureString -String ([IO.File]::ReadAllText($path))",
    "$p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)",
    "try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p); $s.Dispose() }",
  ].join("\n");
  const {stdout} = await promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],
    {windowsHide:true,timeout:10000,maxBuffer:8192});
  return stdout;
}

const table = "/rest/v1/shopling_market_pipeline_ledger";
const fields = "owner_id,goods_key,claim_run_id,ptn_goods_cd,launch_item_id,model_number,product_group_key,status,market_status";
export async function processCategoryQueue(config, keyReader = readKey, request = fetch) {
  const owner = config.onchannelOwnerId;
  if (!config.supabaseUploadEnabled || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(owner) ||
      !config.supabaseSecretKey || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(config.supabaseUrl)) return;
  if (keyReader === readKey && (process.platform !== "win32" ||
      !existsSync(join(process.env.LOCALAPPDATA || "", "CommerceOS","OnChannel","supplier.dpapi")))) return;
  const db = async (params, patch) => {
    const url = new URL(table,config.supabaseUrl);
    url.search = new URLSearchParams({...params, owner_id:"eq."+owner}).toString();
    const response = await request(url, {method:patch ? "PATCH" : "GET", redirect:"error",
      signal:AbortSignal.timeout(10000),
      headers:{...createSupabaseRestHeaders(config.supabaseSecretKey),Prefer:"return=representation"},
      ...(patch ? {body:JSON.stringify(patch)} : {})});
    if (!response.ok) throw Error("CATEGORY_QUEUE_UNAVAILABLE");
    const rows = await response.json();
    if (!Array.isArray(rows)) throw Error("CATEGORY_QUEUE_RESPONSE");
    return rows;
  };
  const pending = {"registration_review->>state":"eq.category_pending",product_group_key:"eq.wholesale1",
    status:"in.(sent,already_registered)"};
  const rows = await db({...pending,select:fields+",registration_review",order:"updated_at.asc",limit:"1"});
  if (rows.length !== 1 || rows[0].owner_id !== owner) return;
  const row = rows[0];
  const peers = await db({select:fields,launch_item_id:"eq."+row.launch_item_id,limit:"1000"});
  const where = {...pending,goods_key:"eq."+row.goods_key,claim_run_id:"eq."+row.claim_run_id,
    ptn_goods_cd:"eq."+row.ptn_goods_cd, "registration_review->>linkId":"eq."+row.registration_review.linkId,
    "registration_review->>marketProduct":"eq."+row.registration_review.marketProduct};
  const update = {updated_at:new Date().toISOString()};
  if (categoryReady(row,peers)) {
    let result;
    try { result = await checkSupplierCategory(row,peers,await keyReader(),request); }
    catch {
      result = {state:"category_review",note:"온채널 공급사 조회 실패 · 승인, IP 및 응답 확인 필요"};
    }
    if (!result) return;
    update.registration_review = {...row.registration_review,...result,checkedAt:update.updated_at};
    update.message = result.note.slice(0,1000);
  }
  // Unfinished siblings rotate behind other products. No marketplace operation is retried.
  const saved = await db({...where,select:"goods_key,registration_review"},update);
  if (saved.length !== 1 || saved[0].goods_key !== row.goods_key ||
      saved[0].registration_review?.state !== (update.registration_review?.state ?? "category_pending"))
    throw Error("CATEGORY_QUEUE_STALE");
  return saved[0].registration_review.state;
}
