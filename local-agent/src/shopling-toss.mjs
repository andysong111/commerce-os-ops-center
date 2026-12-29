// The reader uses A4's full option list, including sold-out rows. It must distinguish
// a confirmed empty mall option from a hidden or failed lookup. No marketplace actions.
import { isDeepStrictEqual as same } from "node:util";
const toss = "SMALL_00194";
const colors = new Set("노란색 노랑 파란색 파랑 검은색 검정 빨간색 빨강 흰색 하얀색 보라색 초록색 분홍색 주황색 회색 갈색 하늘색 블랙 화이트 그레이 핑크 레드 블루 네이비 베이지 브라운 그린 옐로우 퍼플 오렌지 실버 골드 아이보리 카키 민트 라벤더".split(" "));
const compact = s => typeof s === "string" ? s.normalize("NFKC").replace(/\s/g,"") : "";
const safe = s => typeof s === "string" && !!compact(s) && !/[,\r\n]/.test(s) && s.trim() === s;
function check(ok, reason) { if (!ok) throw Error(reason); }
const unique = xs => new Set(xs).size === xs.length;
const payload = ({title,detail,barcode,location,extra,stock}) => ({title,detail,barcode,location,extra,stock});

function bind(plan, view) {
  const n = {retail1:1,retail2:2}[plan.group];
  check(n && plan.profile === "소매"+n && plan.partner.startsWith("SM"+n+"_") &&
    plan.mall === toss && plan.jobId && plan.launchItemId && /^\d{5,9}$/.test(plan.goodsKey) &&
    view.goodsKey === plan.goodsKey && view.partner === plan.partner && view.group === plan.group &&
    view.category === plan.category && view.category && view.mall === toss && view.tossCategory &&
    view.allStatuses === true && view.complete === true && view.readId && view.session &&
    Array.isArray(view.skus) && view.skus.length === plan.options.length && plan.options.length, "product_binding");
  const skus = plan.options.map(o => {
    const rows = view.skus.filter(s => s.barcode === o.barcode);
    check(rows.length === 1 && /^\d{12}$/.test(o.barcode) && safe(o.title) && safe(o.detail) &&
      safe(o.location) && Number.isSafeInteger(o.extra) && o.extra >= 0 && ["ON_SALE","SOLD_OUT"].includes(o.stock) &&
      same(payload(rows[0]),o) && /^[1-9]\d*$/.test(rows[0].code),"sku_binding");
    return rows[0];
  });
  check(unique(skus.map(s=>s.code)) && unique(skus.map(s=>s.location)) &&
    unique(skus.map(s=>compact(s.detail).toLowerCase())) && skus.every(s=>s.title===skus[0].title),"duplicate_or_multi_axis");
  // A18 has one flag. A pre-existing Coupang override is safe only when every
  // name, value and underlying option code is identical to the ordinary option.
  const cp = view.coupang;
  check(cp?.mall==="SMALL_00012" && cp.complete===true && Array.isArray(cp.links) &&
    ((cp.saved===false && !cp.links.length) || (cp.saved===true && cp.links.length===skus.length &&
    skus.every(s=>cp.links.some(l=>l.code===s.code && same(l.values,{[s.title]:s.detail}))))),"coupang_override");
  check(view.toss?.complete===true && typeof view.toss.saved==="boolean" &&
    Array.isArray(view.toss.links) && (view.toss.saved || view.toss.links.length===0),"toss_unknown");
  return skus;
}

export function planTossOptions(plan, view) {
  const skus=bind(plan,view);
  const attrs=view.fields;
  check(Array.isArray(attrs) && attrs.length && attrs.every(f=>safe(f.name) &&
    ["required","one","optional"].includes(f.kind) && (f.kind!=="one" || safe(f.group))) &&
    unique(attrs.map(f=>compact(f.name))),"category_fields");
  const title=skus[0].title;
  const semantic=/^(옵션|선택|구성)$/.test(title) && skus.every(s=>colors.has(s.detail)) ? "색상" : title;
  check(!/^(옵션|선택|구성|단품)$/.test(semantic),"ambiguous_axis");
  let matches=attrs.filter(f=>f.name===semantic);
  if(!matches.length && semantic==="색상") matches=attrs.filter(f=>f.name==="색상/디자인");
  check(matches.length===1,"category_axis");
  const axis=matches[0], selected=[axis];
  // Only unambiguous, pre-verified product facts may supply constant fields.
  // Never infer quantity from a warehouse code, stock, pack size or default 1.
  const facts=plan.tossFacts||{};
  for(const f of attrs)if(f.kind==="required" && f!==axis)selected.push(f);
  for(const g of new Set(attrs.filter(f=>f.kind==="one").map(f=>f.group))){
    if(axis.kind==="one" && axis.group===g)continue;
    const hits=attrs.filter(f=>f.kind==="one" && f.group===g && Object.hasOwn(facts,f.name));
    check(hits.length===1,"choice_required");
    selected.push(hits[0]);
  }
  check(selected.length<=3,"max_three");
  selected.sort((a,b)=>attrs.indexOf(a)-attrs.indexOf(b));
  const fields=selected.map(f=>{
    const values=f===axis?skus.map(s=>s.detail):[facts[f.name]];
    check(values.every(v=>safe(v) && (!f.allowed || f.allowed.includes(v)) &&
      (!f.unit || /^[1-9]\d*$/.test(v))) && (!f.unit || f===axis && f.unitVerified===true ||
      f!==axis && plan.units?.[f.name]===f.unit),"missing_or_invalid_value");
    return {name:f.name,unit:f.unit||"",values};
  });
  const links=skus.map((s,i)=>({code:s.code,values:Object.fromEntries(fields.map(f=>[f.name,f.values[i]??f.values[0]]))}));
  const desired={mall:toss,category:view.tossCategory,fields,links};
  if(view.toss.saved)check(matchesToss(view.toss,desired),"preserve_existing_toss");
  return desired;
}

function matchesToss(actual, desired) {
  return actual?.complete===true && actual.mall===toss && actual.category===desired.category &&
    same(actual.fields,desired.fields) && Array.isArray(actual.links) && actual.links.length===desired.links.length &&
    desired.links.every(w=>actual.links.some(l=>same(w,l)));
}

export async function prepareTossOptions(plan, a4, checkpoint, now=Date.now) {
  // No automatic resave on a resumed/uncertain attempt. Only independent readback.
  let started=false;
  try{
    check(["pending","saving","verify"].includes(plan.state),"invalid_state");
    const first=await a4.openProduct(plan);
    const desired=planTossOptions(plan,first);
    if(!first.toss.saved){
      check(plan.state==="pending","unconfirmed_save");
      const draft=await a4.combineToss(first,desired.fields,desired);
      check(draft?.opener===first.readId && draft.session===first.session && draft.goodsKey===plan.goodsKey &&
        matchesToss(draft,desired),"unlinked_or_phantom");
      check(a4.canSave===true,"save_unverified");
      check(await checkpoint("saving")===true,"stale_job");
      started=true;
      check(await a4.savePopup(first,draft)===true,"popup_save_unknown");
      // A new A4 window must prove persistence. Never save the entire parent form.
    }
    const fresh=await a4.reopenProduct(plan);
    bind(plan,fresh);
    check(fresh.readId!==first.readId && fresh.session===first.session &&
      same(first.skus,fresh.skus) && same(first.coupang,fresh.coupang) &&
      same(first.fields,fresh.fields) && fresh.tossCategory===first.tossCategory &&
      fresh.toss.saved && matchesToss(fresh.toss,desired),"readback_mismatch");
    const {jobId,goodsKey,partner,group,category,mall}=plan;
    return {state:"verified",proof:{jobId,goodsKey,partner,group,category,mall,linked:desired.links.length,
      checkedAt:now(),commonUnchanged:true,coupangEquivalent:true,independentReadback:true}};
  }catch(e){
    return {state:started||plan.state==="saving"?"verify":"hold",
      reason:/^[a-z_]{3,40}$/.test(e?.message)?e.message:"a4_unavailable"};
  }finally{if(a4.closeOwned)await a4.closeOwned();}
}

export async function runRetailPlan(step, a4) {
  if (!a4) return;
  const claim=await step({op:"claim"});
  if(!claim?.plan)return claim?.state;
  const plan=claim.plan;
  const {jobId,attempt,group,goodsKey}=plan;
  const id={jobId,attempt,group,goodsKey};
  const result=await prepareTossOptions(plan,a4,async()=>
    (await step({...id,op:"authorize"}))?.authorized===true);
  return (await step({...id,op:"finish",result}))?.state;
}

export async function processRetailQueue(config,a4,request=fetch){
  if(!a4)return;
  const {retailStep}=await import("./shopling-toss-store.mjs");
  return runRetailPlan(input=>retailStep(config,input,request),a4);
}
