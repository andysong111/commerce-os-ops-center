import { createHash, createHmac, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { createSupabaseAdminClient } from "./supabase/admin";
import { partnerUrl } from "./partnerSite.ts";

type Db=NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;
type Member={
  id:string; revision:string; email:string; active:boolean; password_hash:string|null;
  invite_until:string|null; invite_hash:string|null;
  requested:boolean; saurus_id:string|null;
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
const handoffs="partner_catalog_handoffs";
const browserProof="__Host-dsm-signin";
const proofCookie=(secret:string)=>browserProof+"="+secret+"; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age="+(secret?1800:0);
const secretKey=()=>process.env.AI_SAURUS_OPS_BRIDGE_SECRET?.trim()??"";
const sign=(purpose:string,data:string)=>createHmac("sha256",secretKey()).update("saurus-partner-v1/"+purpose+"\n"+data).digest("hex");
const tooOften=()=>json({message:"시도 횟수가 많습니다. 10분 뒤 다시 시도해 주세요."},429);
const expired=()=>json({message:"연결이 만료됐습니다. 처음 시작한 브라우저에서 다시 로그인해 주세요."},409);
const ipOf=(r:Request)=>r.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() || r.headers.get("x-real-ip") || "local";
const pending=()=>json({ok:true,pending:true});

async function openSession(db:Db,owner:string,id:string,revision:string) {
  const key=token();
  check(await db.from(sessions).insert({owner_id:owner,member_id:id,revision,
    token_hash:hash(key),expires_at:new Date(Date.now()+604800000).toISOString()}).select("member_id"));
  return json({ok:true},200,key);
}

async function beginSignIn(db:Db,owner:string,request:Request,signup:boolean) {
  if (secretKey().length<32) return json({message:"AI 사우루스 연결 설정이 필요합니다."},503);
  if(!await allowed(db,"start/"+ipOf(request),60)) return tooOften();
  const now=Date.now(), secret=token(),challenge=hash(secret);
  check(await db.from(handoffs).delete().lt("expires_at",new Date(now).toISOString()));
  check(await db.from(handoffs).insert({owner_id:owner,challenge,digest:null,
    expires_at:new Date(now+1800000).toISOString()}));
  const start=challenge+"."+now;
  const target=new URL("https://ai-saurus.com/kr/partner-signin");
  target.searchParams.set("mode",signup?"signup":"login");
  target.searchParams.set("state",start+"."+sign("start",start));
  const response=json({ok:true,target:target.href});
  response.headers.append("Set-Cookie",proofCookie(secret));
  return response;
}

// Only the authenticated SaaS server can fill an unexpired challenge, once.
export async function receiveSaurusIdentity(db:Db,owner:string,request:Request) {
  const proof=request.headers.get("x-partner-proof")??"";
  const raw=await request.text();
  const deny=()=>json({ok:false},403);
  if(secretKey().length<32 || !secretPattern.test(proof) || raw.length>1024 ||
    !timingSafeEqual(Buffer.from(proof),Buffer.from(sign("identity",raw)))) return deny();
  const data=JSON.parse(raw);
  const now=Date.now(), email=emailOf(data.email);
  if(!Number.isSafeInteger(data.at) || Math.abs(now-data.at)>60000 ||
    !valid(email) || email!==data.email || typeof data.subject!=="string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.subject) ||
    typeof data.challenge!=="string" || typeof data.digest!=="string" ||
    !secretPattern.test(data.challenge) || !secretPattern.test(data.digest)) return deny();
  const result=check<unknown[]>(await db.from(handoffs).update({email,saurus_id:data.subject,
    digest:data.digest,expires_at:new Date(now+120000).toISOString()})
    .eq("owner_id",owner).eq("challenge",data.challenge).is("digest",null)
    .gt("expires_at",new Date(now).toISOString()).select("challenge"));
  return result.length===1?json({ok:true}):expired();
}

async function finishSignIn(db:Db,owner:string,request:Request,code:string) {
  const secret=request.headers.get("cookie")?.split(";").map(s=>s.trim())
    .find(s=>s.startsWith(browserProof+"="))?.slice(browserProof.length+1)??"";
  if(!secretPattern.test(code) || !secretPattern.test(secret)) return expired();
  if(!await allowed(db,"finish/"+ipOf(request),60)) return tooOften();
  const identity=check<{email:string;saurus_id:string}|null>(await db.from(handoffs).delete()
    .eq("owner_id",owner).eq("challenge",hash(secret)).eq("digest",hash(code))
    .gt("expires_at",new Date().toISOString()).select("email,saurus_id").maybeSingle());
  if(!identity) return expired();
  const {email,saurus_id}=identity;
  const conflict=()=>json({message:"연결된 계정을 확인할 수 없습니다. 공급사에 문의해 주세요."},403);
  const subject=check<{email:string}|null>(await db.from(members).select("email").eq("owner_id",owner)
    .eq("saurus_id",saurus_id).maybeSingle());
  if(subject && subject.email!==email) return conflict();
  if(!subject) check(await db.from(members).upsert({owner_id:owner,email,saurus_id,active:false,requested:true},
    {onConflict:"owner_id,email",ignoreDuplicates:true}));
  const row=check<Member|null>(await db.from(members)
    .select("id,revision,active,requested,saurus_id,invite_until").eq("owner_id",owner).eq("email",email).maybeSingle());
  if(!row || (row.saurus_id && row.saurus_id!==saurus_id)) return conflict();
  if(!row.active && !row.requested) return json({message:"사용이 중지된 계정입니다. 공급사에 문의해 주세요."},403);
  if(row.invite_until && !(Date.parse(row.invite_until)>Date.now())) return conflict();
  if(!row.saurus_id || row.invite_until) {
    const linked=check<{revision:string}[]>(await db.from(members).update({saurus_id,invite_hash:null,invite_until:null,revision:randomUUID()})
      .eq("owner_id",owner).eq("id",row.id).eq("revision",row.revision).select("id,revision"));
    if(linked.length!==1) return conflict();
    row.revision=linked[0].revision;
  }
  const response=row.active?await openSession(db,owner,row.id,row.revision):pending();
  response.headers.append("Set-Cookie",proofCookie(""));
  return response;
}

export async function accountRequest(db:Db,owner:string,request:Request,body:Record<string,unknown>) {
  const action=body.action;
  if(action==="saurusStart") return beginSignIn(db,owner,request,body.signup===true);
  if(action==="saurusFinish") return finishSignIn(db,owner,request,String(body.code??""));
  if (action==="logout") {
    const key=sessionToken(request);
    if (secretPattern.test(key)) check(await db.from(sessions).delete().eq("token_hash",hash(key)).eq("owner_id",owner).select("member_id"));
    return json({ok:true},200,"");
  }
  const email=emailOf(body.email), pw=typeof body.password==="string"?body.password:"";
  if(action==="requestSignup") {
    if(!valid(email)) return json({message:"이메일을 확인해 주세요."},400);
    if(!await allowed(db,"request/"+ipOf(request),12) || !await allowed(db,"signup/"+owner+"/"+email,3)) return tooOften();
    // The owner provides the one-time link before a local password can be set.
    check(await db.from(members).upsert({owner_id:owner,email,active:false,requested:true},
      {onConflict:"owner_id,email",ignoreDuplicates:true}));
    return pending();
  }
  if (!valid(email) || !["activate","login"].includes(String(action)) || !pw || pw.length>128) return fail();
  if (action==="activate" && pw.trim().length<15) return json({message:"비밀번호를 15자 이상으로 설정해 주세요."},400);
  const ip=ipOf(request);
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
  return openSession(db,owner,row.id,revision!);
}

// The owner sends the single-use URL through a channel of their choice. No email is sent here.
export async function manageMembers(db:Db,owner:string,body:Record<string,unknown>) {
  const action=body.action,email=emailOf(body.email);
  if (action==="members") {
    const offset=Number(body.offset??0);
    if (!Number.isSafeInteger(offset) || offset<0 || offset>1000000) return json({message:"목록 범위를 확인해 주세요."},400);
    const q=db.from(members).select("id,email,active,requested,saurus_id,invite_until").eq("owner_id",owner);
    if (email) q.eq("email",email);
    const list=check<Member[]>(await q.order("requested",{ascending:false}).order("email",{ascending:true}).range(offset,offset+20));
    return json({more:list.length>20,rows:list.slice(0,20).map(r=>({
      id:r.id,email:r.email,saurus:!!r.saurus_id,state:r.requested?"승인 대기":!r.active?"중지":!r.invite_until?"사용 중":Date.parse(r.invite_until)>Date.now()?"초대 중":"초대 만료",
    }))});
  }
  if (!valid(email)) return json({message:"이메일 주소를 확인해 주세요."},400);
  const row=check<Member|null>(await db.from(members).select("id,revision,requested,saurus_id").eq("owner_id",owner).eq("email",email).maybeSingle());
  if (action==="memberInvite" && row) return json({message:"이미 등록된 이메일입니다. 목록에서 재초대할 수 있어요."},409);
  if (action!=="memberInvite" && (!row || row.id!==body.id)) return json({message:"계정 정보를 다시 확인해 주세요."},409);
  const key=token(),active=action!=="memberDisable";
  if(action==="memberApprove"){
    if(!row?.requested || !row.saurus_id) return json({message:"승인 대기 중인 AI 사우루스 회원을 확인해 주세요."},409);
    const approved=check<unknown[]>(await db.from(members).update({requested:false,active:true,revision:randomUUID()})
      .eq("owner_id",owner).eq("id",row.id).eq("revision",row.revision).eq("requested",true).select("id"));
    return approved.length===1?json({ok:true}):json({message:"가입 상태를 다시 확인해 주세요."},409);
  }
  const values={revision:randomUUID(),active,requested:false,password_hash:null,invite_hash:active?hash(key):null,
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
