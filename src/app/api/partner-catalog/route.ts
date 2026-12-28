import { createHash, randomBytes } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getOpsCurrentUser } from "@/lib/supabase/currentUser";
import { isOpsLoginTemporarilyDisabled, isSameOriginOpsRequest, temporaryOpsIdentity } from "@/lib/opsLoginBypass";
import { mobileWorkCenterConfig } from "@/lib/mobileWorkCenterAuth";
import { checkSelection, type Published } from "@/lib/partnerCatalogSync";
import { catalogAutomation, runCatalogStep } from "@/lib/partnerCatalogJob";
import { clean, documentKinds, modelPattern, type Catalog, type DocumentTarget, type Kind, type Progress, type Proof } from "@/lib/partnerCatalog";
import { documentType, fresh, maxDocumentBytes } from "@/lib/partnerCatalogVerify";

export const runtime = "nodejs";
export const maxDuration = 300;

const headers = { "Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff", "Referrer-Policy":"no-referrer" };
const json = (data:unknown,status=200) => Response.json(data,{status,headers});
const error = (message:string,status=400) => json({message},status);
const denied = () => error("이 화면에 접근할 권한이 없습니다. 로그인 또는 공유 링크를 확인해 주세요.",403);
const hash = (key:string) => createHash("sha256").update(key).digest("hex");
const stateTable = "partner_catalog_state", accessTable="partner_catalog_access", docsTable="partner_catalog_documents";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
type Db = NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;
type Snapshot = { published:Published|null; progress:Progress|null; models:DocumentTarget[] };
type Auth = { db:Db; owner:string; admin:boolean; token:string };
function checked<T>(result:{data:unknown;error:unknown}) {
  if (result.error) throw Error("DATABASE");
  return result.data as T;
}
async function auth(request:Request):Promise<Auth|null> {
  const owner = mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId;
  const key = request.headers.get("x-partner-key");
  if (key !== null) {
    if (isOpsLoginTemporarilyDisabled() || !/^[a-f0-9]{64}$/.test(key)) return null;
    const db=await createSupabaseAdminClient();
    if (!db) throw Error("DATABASE");
    const token = hash(key);
    const row = checked<{expires_at:string}|null>(await db.from(accessTable).select("expires_at")
      .eq("owner_id",owner).eq("token_hash",token).maybeSingle());
    return row && Date.parse(row.expires_at)>Date.now() ? {db,owner,admin:false,token} : null;
  }
  const {user} = await getOpsCurrentUser();
  if (!user || user.id!==owner) return null;
  const db=await createSupabaseAdminClient();
  if (!db) throw Error("DATABASE");
  return {db,owner,admin:true,token:""};
}
async function current(a:Auth) {
  const fields = a.admin ? "published,models,progress" : "published";
  return checked<Snapshot|null>(await a.db.from(stateTable).select(fields).eq("owner_id",a.owner).maybeSingle());
}
function active(p?:Published|null) {
  return p?.items.filter(i=>i.listings.every(l=>fresh(l.checked))) ?? [];
}
async function catalog(a:Auth) {
  const {db,owner,admin} = a;
  const snapshot = await current(a), published=snapshot?.published;
  const items = active(published), live = new Set(items.map(i=>i.model));
  const query = db.from(docsTable).select("id,model,kind,number,visible,mime").eq("owner_id",owner);
  if (!admin) query.eq("visible",true);
  const docs = checked<(Proof & {mime:string|null})[]>(await query.order("created_at",{ascending:false}));
  const data:Catalog = {
    items, checked:published?.checked ?? null, months:published?.months ?? [],
    proofs:docs.filter(d=>admin || (d.visible && live.has(d.model))).map(d=>({
      id:d.id,model:d.model,kind:d.kind,number:d.number,visible:d.visible,file:!!d.mime,
    })),
  };
  if (admin) {
    const access=checked<{expires_at:string}|null>(await db.from(accessTable).select("expires_at").eq("owner_id",owner).maybeSingle());
    data.admin = { progress:snapshot?.progress ?? null, models:snapshot?.models ?? [], automatic:await catalogAutomation(db),
      expires:access && Date.parse(access.expires_at)>Date.now() ? access.expires_at : null,
      counts:published?.counts ?? {}, missing:published?.missing ?? [], sharing:!isOpsLoginTemporarilyDisabled() };
  }
  return json(data);
}
async function upload(a:Auth, request:Request) {
  if (Number(request.headers.get("content-length")) > maxDocumentBytes+32768) throw Error("FILE");
  const form=await request.formData();
  const model=clean(form.get("model")), kind=clean(form.get("kind")) as Kind, number=clean(form.get("number"));
  if (!modelPattern.test(model) || !documentKinds.includes(kind) || number.length>120) return error("모델과 인증 정보를 확인해 주세요.");
  const record=checked<{models:DocumentTarget[]}|null>(await a.db.from(stateTable).select("models").eq("owner_id",a.owner).maybeSingle());
  if (!record?.models.some(m=>m.model===model)) return error("상품마스터에서 확인된 모델을 선택해 주세요.");
  const file = form.get("file");
  const attachment:Record<string,string>={};
  if (file instanceof File && file.size) {
    if (file.size>maxDocumentBytes) throw Error("FILE");
    const bytes=Buffer.from(await file.arrayBuffer());
    const mime=documentType(bytes);
    if (mime!==file.type) throw Error("FILE");
    attachment.mime=mime;
    attachment.payload=bytes.toString("base64");
  }
  if (!number && !attachment.payload) return error("인증번호 또는 파일을 입력해 주세요.");
  checked(await a.db.from(docsTable).insert({owner_id:a.owner,model,number,kind,...attachment,visible:form.get("visible")==="on"}).select("id"));
  return json({ok:true});
}
async function download(a:Auth,id:string) {
  const query=a.db.from(docsTable).select("model,visible,mime,payload").eq("owner_id",a.owner).eq("id",id);
  if (!a.admin) query.eq("visible",true);
  const doc=checked<{model:string;mime:string;payload:string;visible:boolean}|null>(await query.maybeSingle());
  if (!doc?.payload || !a.admin && (!doc.visible || !active((await current(a))?.published).some(p=>p.model===doc.model))) return denied();
  const bytes=Buffer.from(doc.payload,"base64");
  if (documentType(bytes)!==doc.mime) return denied();
  return new Response(new Uint8Array(bytes),{headers:{ ...headers, "Content-Type":doc.mime, "Content-Security-Policy":"sandbox",
    "Content-Disposition":'attachment; filename="'+doc.model+'-'+id.slice(0,8)+'.'+doc.mime.split("/")[1]+'"' }});
}
async function post(a:Auth,request:Request) {
  const { db,owner,admin } = a;
  if (request.headers.get("content-type")?.startsWith("multipart/form-data")) return admin ? upload(a,request) : denied();
  if (!request.headers.get("content-type")?.startsWith("application/json") || Number(request.headers.get("content-length"))>8192)
    return error("요청을 확인해 주세요.");
  const body = await request.json().catch(()=>null);
  const action=body?.action, id=clean(body?.id);
  if (action==="download" && uuid.test(id)) return download(a,id);
  if (action==="verify") {
    const published=(await current(a))?.published;
    if (!published || published.checked!==body.checked) throw Error("SELECTION");
    if (!admin) {
      const changed=checked<unknown[]>(await db.from(accessTable).update({last_check:new Date().toISOString()})
        .eq("owner_id",owner).eq("token_hash",a.token).lt("last_check",new Date(Date.now()-6000).toISOString()).select("owner_id"));
      if (!changed.length) return error("잠시 후 다시 확인해 주세요.",429);
    }
    return json(await checkSelection(published,body.rows));
  }
  if (!admin) return denied();
  if (action==="start" || action==="next") return json(await runCatalogStep(db,owner,action));
  if (action==="automatic" && typeof body.enabled==="boolean")
    return json({enabled:await catalogAutomation(db,body.enabled)});
  if (action==="invite") {
    if (isOpsLoginTemporarilyDisabled()) return error("커머스OS 로그인을 활성화한 뒤에만 공유할 수 있어요.",409);
    const key=randomBytes(32).toString("hex"), expires=new Date(Date.now()+30*86400000).toISOString();
    checked(await db.from(accessTable).upsert({owner_id:owner,token_hash:hash(key),expires_at:expires},{onConflict:"owner_id"}).select("owner_id"));
    return json({key,expires});
  }
  if (action==="revoke") {
    checked(await db.from(accessTable).delete().eq("owner_id",owner).select("owner_id"));
    return json({ok:true});
  }
  if (uuid.test(id) && (action==="remove" || action==="visibility" && typeof body.visible==="boolean")) {
    const q=db.from(docsTable);
    const change=action==="remove" ? q.delete() : q.update({visible:body.visible});
    const result = checked<unknown[]>(await change.eq("id",id).eq("owner_id",owner).select("id"));
    return result.length ? json({ok:true}) : error("서류가 없습니다.",404);
  }
  return error("요청을 확인해 주세요.");
}
const messages:Record<string,string>={
  CONFLICT:"다른 화면에서 갱신 중입니다. 새로고침해 주세요.",
  MASTER:"상품마스터에서 판매 대상 모델을 확인할 수 없습니다.", GOODS:"샵플링 상품과 B코드 연결을 확인해 주세요.",
  LINKS:"연결된 도매꾹 상품번호가 없습니다.", HOLD:"판매처에서 조회를 제한했습니다. 잠시 후 이어서 갱신해 주세요.",
  EMPTY:"판매 확인을 통과한 상품이 없어 기존 목록을 유지했습니다. 판매 페이지 응답을 확인해 주세요.",
  EXPIRED:"갱신 작업이 만료됐습니다. 처음부터 다시 시작해 주세요.",
  FILE:"2MB 이하의 PDF, PNG, JPG, WebP 파일을 선택해 주세요.",
  SELECTION:"목록이 변경되었거나 확인 기한이 지났습니다. 새로고침 후 다시 선택해 주세요.",
  DATABASE:"상품 찾기 저장소에 연결하지 못했습니다. 서버 설정과 DB 설치 상태를 확인해 주세요.",
};
async function handle(request:Request) {
  let admin=false;
  try {
    if (request.method==="POST" && !isSameOriginOpsRequest(request)) return denied();
    const a=await auth(request);
    if (!a) return denied();
    admin=a.admin;
    return await (request.method==="GET" ? catalog(a) : post(a,request));
  } catch (cause) {
    const key = cause instanceof Error ? cause.message : "";
    if (key==="SELECTION" || key==="HOLD" || admin && messages[key]) return error(messages[key],key==="FILE"?400:409);
    return error(admin ? "원장 또는 판매처를 확인하지 못했습니다. 저장한 단계부터 다시 시도해 주세요." :
      "상품 정보를 불러올 수 없습니다. 잠시 후 다시 시도해 주세요.",503);
  }
}
export const GET = handle;
export const POST = handle;
