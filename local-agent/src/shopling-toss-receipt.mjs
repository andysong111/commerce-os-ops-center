import {createHash,randomUUID} from "node:crypto";
import {isDeepStrictEqual as same} from "node:util";
const target="https://admin1.shopling.co.kr/prod/prodMallOpt.phtml";
export function expectedForm(scope,draft){
  const fields=draft.fields;
  return [["mode","save"],["sv_clear",""],["prod_id",scope.goodsKey],["s_cate_cd",scope.standard],
    ["small_cd","SMALL_00194"],["sv_title",fields.map(f=>f.name).join(",")],
    ...draft.links.flatMap(l=>[["sv_value[]",fields.map(f=>l.values[f.name]+f.unit).join(",")],["sv_opt_id[]",l.code]])];
}

export function samePost(raw,expected){
  if(!raw || raw.length>250000 || /%(?![0-9a-f]{2})/i.test(raw))return false;
  for(const enc of ["utf-8","euc-kr"]){
    try{
      const decode=x=>new TextDecoder(enc,{fatal:true}).decode(Uint8Array.from(
        x.replace(/\+/g," ").replace(/%([a-f0-9]{2})/gi,(_,h)=>String.fromCharCode(parseInt(h,16))),c=>c.charCodeAt(0)));
      if(same(raw.split("&").map(x=>x.split("=").map(decode)),expected))return true;
    }catch{continue;}
  }
  return false;
}

// The 2026-12-29 pilot persisted only the popup. No call to prodAction is allowed.
export function popupReceipt(checkBinding){
  let record;
  return {
    async reserve(scope,page,draft){
      if(record||scope.endpoint!==target||scope.stage!=="popup"||scope.mall!=="SMALL_00194"||
        draft.mall!==scope.mall||draft.goodsKey!==scope.goodsKey||!draft.complete||draft.saved||
        !(await checkBinding()))return null;
      const expected=expectedForm(scope,draft);
      const form=await page.evaluate(()=>[...new FormData(document.forms.frm_sv)]);
      if(!same(form,expected))return null;
      const reservation=randomUUID();
      const ticket=record={scope,reservation,request:null};
      await page.route("**/*",async route=>{
        const r=route.request();
        if(r.method()!=="POST")return route.fallback();
        try{
          if(!ticket.request && r.url()===target && r.isNavigationRequest() &&
            r.frame().parentFrame()===page.mainFrame() && r.frame().name()==="cp_sv_frame" &&
            r.headers()["content-type"]?.startsWith("application/x-www-form-urlencoded") &&
            samePost(r.postDataBuffer().toString("ascii"),expected) && await checkBinding() && !ticket.request){
            ticket.request=r;
            return route.continue();
          }
        }catch{/* reject any unknown origin or detached frame */}
        return route.abort();
      });
      ticket.response=page.waitForResponse(r=>r.request()===ticket.request,{timeout:14000}).catch(()=>null);
      return reservation;
    },
    async receipt(reservation){
      if(!record || record.reservation!==reservation)return null;
      const res=await record.response;
      if(!res||res.url()!==target||res.status()!==200)return null;
      const bytes=await res.body();
      if(bytes.length>50000)return null;
      const ok=["utf-8","euc-kr"].some(enc=>{
        const s=new TextDecoder(enc).decode(bytes);
        return /alert\(\s*['"]저장되었습니다\.['"]\s*\)/.test(s) && /parent\.location/.test(s) &&
          /cp_sv_wait/.test(s) && !/cp_save_fail|로그인|오류|실패/.test(s);
      });
      return {original:true,accepted:ok,reservation,scope:record.scope,hash:createHash("sha256").update(bytes).digest("hex")};
    }
  };
}
