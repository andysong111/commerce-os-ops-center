import {isDeepStrictEqual as same} from "node:util";
import {randomUUID} from "node:crypto";
import {createSupabaseRestHeaders} from "./supabase-upload.mjs";
const toss="SMALL_00194";
function check(ok,key){if(!ok)throw Error(key);}
// Process only the current upload. A lost response after the checkpoint can
// only lead to a fresh lookup, never a second save. No credentials cross into A4.
export async function retailStep(config, input, request=fetch) {
  const owner=config.retailOptionsOwnerId;
  if (!input || !config.supabaseUploadEnabled || !config.supabaseSecretKey ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(owner) ||
      !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(config.supabaseUrl)) return;
  const db=async (where,patch,ledger=false)=>{
    const url=new URL(ledger?"/rest/v1/shopling_market_pipeline_ledger":"/rest/v1/product_launch_upload_jobs",config.supabaseUrl);
    url.search=new URLSearchParams({...where,owner_id:"eq."+owner}).toString();
    const r=await request(url,{method:patch?"PATCH":"GET",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{...createSupabaseRestHeaders(config.supabaseSecretKey),Prefer:"return=representation"},
      ...(patch?{body:JSON.stringify(patch)}:{})});
    check(r.ok,"queue_unavailable");
    const rows=await r.json();
    if(ledger){
      check(!patch && Array.isArray(rows) && rows.length<=12,"ledger_ambiguous");
      return rows;
    }
    check(Array.isArray(rows) && rows.length<=1,"queue_ambiguous");
    return rows[0];
  };
  const fields="id,owner_id,launch_item_id,updated_at,status,result";
  const op=input.op;
  const follow=["authorize","finish"].includes(op);
  check(follow || op==="pending" || op==="claim","unknown_stage");
  if(follow)check(/^[\w-]{1,80}$/.test(input.jobId) && /^[a-f0-9-]{36}$/.test(input.attempt),"wrong_stage");
  let job=await db(follow?{select:fields,status:"eq.success",id:"eq."+input.jobId,"result->toss_options->>state":"eq.working"}:{select:fields,status:"eq.success","result->toss_options->>state":"in.(pending,verify,working)",
    order:"updated_at.asc",limit:"1"});
  // An SEO request can come hours later. Only an actually claimed, unsent
  // ledger entry can ask for another lookup. Never renew by changing a date.
  let refresh;
  if(!job && !follow && config.retailOptionsRefresh===true){
    const claims=await db({select:"owner_id,launch_item_id,goods_key,product_group_key,ptn_goods_cd",
      status:"eq.claimed",market_status:"eq.pending",submit_armed_at:"is.null",
      claimed_at:"gte."+new Date(Date.now()-900000).toISOString(),product_group_key:"in.(retail1,retail2)",
      order:"claimed_at.desc",limit:"12"},null,true);
    const first=claims.find(r=>r.owner_id===owner && r.launch_item_id);
    if(!first)return;
    job=await db({select:fields,launch_item_id:"eq."+first.launch_item_id,order:"created_at.desc",limit:"1"});
    if(!job || job.status!=="success" || !["verified","hold"].includes(job.result?.toss_options?.state))return;
    refresh=job.result.toss_options.plans?.find(p=>p.state==="verified" && Number.isFinite(p.proof?.checkedAt) &&
      Date.now()-p.proof.checkedAt>780000 && claims.some(r=>r.owner_id===owner && r.launch_item_id===p.launchItemId &&
        r.goods_key===p.goodsKey && r.product_group_key===p.group && r.ptn_goods_cd===p.partner));
    if(!refresh)return;
  }
  if (!job) return;
  const queue=job.result?.toss_options;
  check(job.owner_id===owner && job.status==="success" && job.id && job.updated_at && job.launch_item_id &&
    queue?.version===1 && queue.plans?.length===2 &&
    queue.plans.every((p,i)=>p.group==="retail"+(i+1) && p.jobId===job.id &&
      p.launchItemId===job.launch_item_id && p.mall===toss),"queue_scope");
  const latest=await db({select:"id",launch_item_id:"eq."+job.launch_item_id,order:"created_at.desc",limit:"1"});
  // An interrupted claim is read-only on recovery. A fresh claim must never
  // race a running browser, even when the database response was delayed.
  const interrupted=queue.state==="working";
  if(!follow && interrupted && Date.now()-Date.parse(job.updated_at)<300000)return {state:"working"};
  if(follow)check(interrupted && job.id===input.jobId && input.attempt===queue.activeAttempt,"wrong_attempt");
  const plan=interrupted ? queue.plans.find(p=>p.attempt===queue.activeAttempt && p.attempt)
    : refresh || queue.plans.find(p=>p.state==="verify") || queue.plans.find(p=>p.state==="pending");
  if (!plan || !latest) return;
  if(op==="pending")return {pending:true};
  const save=async state=>{
    queue.state=state;
    const stamp=new Date(Math.max(Date.now(),Date.parse(job.updated_at)+1)).toISOString();
    const next=await db({select:fields,status:"eq.success",id:"eq."+job.id,updated_at:"eq."+job.updated_at},
      {result:job.result,updated_at:stamp});
    check(next?.id===job.id && next.owner_id===owner && next.status==="success" &&
      Date.parse(next.updated_at)===Date.parse(stamp) && same(next.result?.toss_options,queue),"queue_changed");
    job.updated_at=next.updated_at;
    return true;
  };
  if (latest.id!==job.id) {await save("superseded");return {state:"superseded"};}
  if(op==="claim"){
    if(interrupted || refresh)plan.state="verify";
    plan.attempt=randomUUID();
    queue.activeAttempt=plan.attempt;
    plan.startedAt=Date.now();
    await save("working");
    return {plan:structuredClone(plan)};
  }
  check(plan.goodsKey===input.goodsKey && plan.group===input.group && plan.attempt===input.attempt,"wrong_product");
  if(op==="authorize"){
    check(plan.state==="pending" && Date.now()-plan.startedAt<120000,"stale_authorization");
    plan.state="saving";
    await save("working");
    return {authorized:true};
  }
  const outcome=input.result;
  check(["verified","hold","verify"].includes(outcome?.state),"invalid_result");
  const previous=plan.state;
  delete plan.proof;
  if(outcome.state==="verified"){
    const proof=outcome.proof;
    const {jobId,goodsKey,partner,group,category,mall}=plan;
    const expected={jobId,goodsKey,partner,group,category,mall,linked:plan.options.length,
      checkedAt:proof?.checkedAt,commonUnchanged:true,coupangEquivalent:true,independentReadback:true};
    check(same(proof,expected)&&Number.isSafeInteger(proof.checkedAt)&&
      Math.abs(Date.now()-proof.checkedAt)<120000,"unbound_proof");
    plan.proof={...expected,checkedAt:Date.now()};
    plan.state="verified";
    delete plan.reason;
  }else{
    plan.state=previous==="saving"?"verify":"hold";
    plan.reason=/^[a-z_]{3,40}$/.test(outcome.reason)?outcome.reason:"unconfirmed";
  }
  delete queue.activeAttempt;
  plan.finishedAt=Date.now();
  const states=queue.plans.map(p=>p.state);
  await save(states.includes("verify")?"verify":states.includes("pending")?"pending":
    states.every(s=>s==="verified")?"verified":"hold");
  return {state:plan.state};
}
