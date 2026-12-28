import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { createSupabaseAdminClient } from "./supabase/admin";
import { partnerUrl } from "./partnerSite.ts";

type Db=NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;
type Member={
  id:string; revision:string; email:string; active:boolean; password_hash:string|null;
  invite_until:string|null; invite_hash:string|null;
};
const members="partner_catalog_members", sessions="partner_catalog_access";
const cookieName="__Host-dsm-partner";
const token=()=>randomBytes(32).toString("hex");
const hash=(key:string)=>createHash("sha256").update(key).digest("hex");
const secretPattern=/^[a-f0-9]{64}$/;
const emailOf=(value:unknown)=>String(value??"").trim().toLowerCase();
const valid=(email:string)=>email.length<=254 && /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,63}$/.test(email);
function check<T>(result:{error:unknown;data:unknown}) {
  if (result.error) throw Error("DATABASE");
  return result.data as T;
}
const json=(value:unknown,status=200,cookie?:string)=>Response.json(value,{status,headers:{
  "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
  ...(cookie!==undefined ? {"Set-Cookie":cookieName+"="+cookie+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="+(cookie?604800:0)} : {}),
}});
const fail=()=>json({message:"이메일과 비밀번호 또는 초대 링크를 확인해 주세요."},401);
const sessionToken=(req:Request)=>req.headers.get("cookie")?.split(";").map(t=>t.trim())
  .find(t=>t.startsWith(cookieName+"="))?.slice(cookieName.length+1)??"";
const derive=(password:string,salt:string)=>new Promise<Buffer>((resolve,reject)=>
  scrypt(password,Buffer.from(salt,"hex"),64,{N:131072,r:8,p:1,maxmem:192*1024*1024},
    (err,key)=>err?reject(err):resolve(key)));
async function allowed(db:Db,bucket:string,attempts:number) {
  const r=await db.rpc("partner_login_limit",{p_bucket:hash(bucket),p_limit:attempts});
  return check<boolean>(r)===true;
}

export async function partnerSession(db:Db,owner:string,request:Request) {
  const key=sessionToken(request);
  if (!secretPattern.test(key)) return null;
  const session=check<{member_id:string;revision:string;expires_at:string}|null>(await db.from(sessions)
    .select("member_id,revision,expires_at").eq("owner_id",owner).eq("token_hash",hash(key)).maybeSingle());
  if (!session || !(Date.parse(session.expires_at)>Date.now())) return null;
  const member=check<{id:string;email:string;revision:string}|null>(await db.from(members).select("id,email,revision")
    .eq("owner_id",owner).eq("id",session.member_id).eq("revision",session.revision).eq("active",true).maybeSingle());
  return member ? {id:member.id,email:member.email,revision:member.revision} : null;
}
export async function checkQuota(db:Db,owner:string,member:{id:string;revision:string}) {
  const changed=check<unknown[]>(await db.from(members).update({last_check:new Date().toISOString()})
    .eq("owner_id",owner).eq("id",member.id).eq("revision",member.revision).eq("active",true)
    .lt("last_check",new Date(Date.now()-6000).toISOString()).select("id"));
  return changed.length===1;
}
export async function accountRequest(db:Db,owner:string,request:Request,body:Record<string,unknown>) {
  const action=body.action;
  if (action==="logout") {
    const key=sessionToken(request);
    if (secretPattern.test(key)) check(await db.from(sessions).delete().eq("token_hash",hash(key)).eq("owner_id",owner).select("member_id"));
    return json({ok:true},200,"");
  }
  const email=emailOf(body.email), pw=typeof body.password==="string"?body.password:"";
  if (!valid(email) || !["activate","login"].includes(String(action)) || !pw || pw.length>128) return fail();
  if (action==="activate" && pw.trim().length<15) return json({message:"비밀번호를 15자 이상으로 설정해 주세요."},400);
  const ip=request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim()
    || request.headers.get("x-real-ip") || "local";
  if (!await allowed(db,"ip/"+ip,60) || !await allowed(db,"account/"+owner+"/"+email,10))
    return json({message:"시도 횟수가 많습니다. 10분 뒤 다시 시도해 주세요."},429);
  const row=check<Member|null>(await db.from(members).select("id,revision,email,active,password_hash,invite_hash,invite_until")
    .eq("owner_id",owner).eq("email",email).maybeSingle());
  let revision=row?.revision;
  if (action==="activate") {
    const invite=String(body.invite??"");
    if (!row?.active || !secretPattern.test(invite) || !row.invite_hash || row.invite_hash!==hash(invite) ||
      !(Date.parse(row.invite_until??"")>Date.now()) || row.password_hash) return fail();
    const salt=randomBytes(16).toString("hex");
    const password_hash="s1:"+salt+":"+(await derive(pw,salt)).toString("hex");
    revision=randomUUID();
    const result=check<unknown[]>(await db.from(members).update({password_hash,invite_hash:null,invite_until:null,revision})
      .eq("owner_id",owner).eq("id",row.id).eq("revision",row.revision).eq("invite_hash",row.invite_hash)
      .eq("active",true).select("id"));
    if (result.length!==1) return fail();
  } else {
    const match=row?.password_hash?.match(/^s1:([a-f0-9]{32}):([a-f0-9]{128})$/);
    const key=await derive(pw,match?.[1]??"0".repeat(32));
    if (!row?.active || !match || !timingSafeEqual(key,Buffer.from(match[2],"hex"))) return fail();
  }
  const key=token();
  check(await db.from(sessions).insert({owner_id:owner,member_id:row.id,revision,
    token_hash:hash(key),expires_at:new Date(Date.now()+604800000).toISOString()}).select("member_id"));
  return json({ok:true},200,key);
}

// The owner sends the single-use URL through a channel of their choice. No email is sent here.
export async function manageMembers(db:Db,owner:string,body:Record<string,unknown>) {
  const action=body.action,email=emailOf(body.email);
  if (action==="members") {
    const offset=Number(body.offset??0);
    if (!Number.isSafeInteger(offset) || offset<0 || offset>1000000) return json({message:"목록 범위를 확인해 주세요."},400);
    const q=db.from(members).select("id,email,active,invite_until").eq("owner_id",owner);
    if (email) q.eq("email",email);
    const list=check<Member[]>(await q.order("email",{ascending:true}).range(offset,offset+20));
    return json({more:list.length>20,rows:list.slice(0,20).map(r=>({
      id:r.id,email:r.email,state:!r.active?"중지":!r.invite_until?"사용 중":Date.parse(r.invite_until)>Date.now()?"초대 중":"초대 만료",
    }))});
  }
  if (!valid(email)) return json({message:"이메일 주소를 확인해 주세요."},400);
  const row=check<Member|null>(await db.from(members).select("id,revision").eq("owner_id",owner).eq("email",email).maybeSingle());
  if (action==="memberInvite" && row) return json({message:"이미 등록된 이메일입니다. 목록에서 재초대할 수 있어요."},409);
  if (action!=="memberInvite" && (!row || row.id!==body.id)) return json({message:"계정 정보를 다시 확인해 주세요."},409);
  const key=token(),active=action!=="memberDisable";
  const values={revision:randomUUID(),active,password_hash:null,invite_hash:active?hash(key):null,
    invite_until:active?new Date(Date.now()+72*3600000).toISOString():null};
  if (row) {
    const changed=check<unknown[]>(await db.from(members).update(values).eq("id",row.id).eq("owner_id",owner)
      .eq("revision",row.revision).select("id"));
    if (!changed.length) return json({message:"목록이 변경됐습니다. 다시 조회해 주세요."},409);
    check(await db.from(sessions).delete().eq("member_id",row.id).eq("owner_id",owner).select("member_id"));
  } else {
    check(await db.from(members).insert({...values,owner_id:owner,email}).select("id"));
  }
  return json({url:active ? partnerUrl+"#enroll="+key : null});
}
