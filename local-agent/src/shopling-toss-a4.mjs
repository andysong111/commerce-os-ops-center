// Called only by the common launcher with an exclusive, authenticated lease.
// This module never signs in, attaches to a running browser or looks for tabs.
import {randomUUID} from "node:crypto";
import {isDeepStrictEqual as same} from "node:util";
import {popupReceipt} from "./shopling-toss-receipt.mjs";
import popupModule from "./shopling-toss-popup.cjs";
import {processRetailQueue} from "./shopling-toss.mjs";
const {mallPopup}=popupModule;
const origin="https://kt.shopling.co.kr", mallOrigin="https://admin1.shopling.co.kr";
const cp="SMALL_00012",toss="SMALL_00194";
const check=(ok,reason)=>{if(!ok)throw Error(reason);};
const category=s=>s.trim().replace(/\s*>\s*/g,">");

// A write must be reserved and witnessed by the dedicated launcher. A generic
// 200, window close, UI text or boolean returned by a click is not a receipt.
// Without both capabilities the browser adapter is read-only.
export function boundWriter(capability) {
  if(!capability || typeof capability.reserve!=="function" || typeof capability.receipt!=="function")return null;
  let attempted=false;
  async function save({popup:page,first,draft,standard}){
    const stage="popup";
    const endpoint=mallOrigin+"/prod/prodMallOpt.phtml";
    const formName="frm_sv";
    const selector="#cp_save_btn";
    const button=page.locator(selector+":visible");
    check(first.mall===toss && draft.mall===toss && !draft.saved && draft.complete &&
      first.readId===draft.opener && !attempted &&
      await button.count()===1 && await button.isEnabled(),"save_control");
    const formOK=await page.evaluate(({endpoint,formName})=>{
      const forms=[...document.forms].filter(f=>f.name===formName);
      const f=forms[0];
      return forms.length===1 && f.method==="post" && f.action===endpoint &&
        (f.target==="cp_sv_frame" && f.elements.namedItem("mode")?.value==="save" &&
          f.elements.namedItem("sv_clear")?.value==="" &&
          document.querySelector("#cp_save_btn")?.value.trim()==="저장" &&
          /^\s*(?:return )?cp_save\(/.test(document.querySelector("#cp_save_btn")?.getAttribute("onclick")||""));
    },{endpoint,formName});
    check(formOK,"save_form");
    const scope={stage,session:first.session,readId:first.readId,goodsKey:first.goodsKey,
      partner:first.partner,standard,mall:toss,endpoint};
    // The authority owns the one allowed route, the original frame and receipt.
    // It must reject any extra posted fields, mixed account or product mismatch.
    const reservation=await capability.reserve(scope,page,draft);
    check(typeof reservation==="string" && reservation.length>=12,"save_unreserved");
    attempted=true;
    await button.click({timeout:4500});
    const receipt=await capability.receipt(reservation);
    return receipt?.accepted===true && receipt.original===true && receipt.reservation===reservation &&
      same(receipt.scope,scope);
  }
  return {contract:"shopling-mall-opt-v1",savePopup:save};
}

export function readParent(){
  const all=s=>[...document.querySelectorAll(s)];
  const lookup=s=>all(s).length===1?all(s)[0]:null;
  const keys=all("tr").filter(t=>t.cells[0]?.innerText.trim()==="샵플링상품코드");
  return {
    goodsKey:keys.length===1?keys[0].cells[1]?.innerText.trim():"",
    partner:lookup("input[name=ptn_goods_cd]")?.value.trim(),
    group:lookup("#p_group1")?.selectedOptions[0]?.text.trim(),
    standard:lookup("#standard_ctg_cd")?.value,
    category:lookup("#standard_ctg_nm")?.value,
    option:lookup("input[name=opt_use]:checked")?.value,
    additional:lookup("input[name=add_opt_yn]:checked")?.value,
  };
}

export function readSkus(){
  const titles=document.querySelectorAll('[name^="opt_title"]');
  if(titles.length!==1)throw Error("multiple_common_axes");
  const rows=[...document.querySelectorAll("tr[id^=opt_del_opt_]")];
  if(!rows.length || rows.length!==document.querySelectorAll("input[name^=opt_id]").length)
    throw Error("incomplete_list");
  return rows.map(r=>{
    const field=name=>{
      const hits=[...r.querySelectorAll("[name]")].filter(e=>new RegExp("^"+name+"[0-9]+$").test(e.name));
      if(hits.length!==1)throw Error("missing_field");
      return hits[0].value.trim();
    };
    const amount=field("add_amt");
    if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(amount))throw Error("amount_invalid");
    return {code:field("opt_id"),title:titles[0].value.trim(),detail:field("opt_value"),
      barcode:field("barcode"),location:field("ptn_opt_cd"),extra:Number(amount.replaceAll(",","")),
      stock:({B:"ON_SALE",C:"SOLD_OUT"})[field("opt_status")]};
  });
}

export function createA4(lease) {
  const {context,home,account,verify}=lease;
  const writer=boundWriter(lease.mallOptionCapability ?? (lease.tossPopupAuthorized===true?
    popupReceipt(async()=>{await assertSource(view);return await popup.opener()===owner;}):null));
  const session=randomUUID();
  let owner,popup,frame,view,identity,product,warning=false,guard,posted=false;
  const canSave=!!writer;
  const watch=async dialog=>{
    if(!(posted && dialog.page()===popup && dialog.type()==="alert" && dialog.message().trim()==="저장되었습니다."))warning=true;
    await dialog.dismiss().catch(()=>{});
  };
  const intact=async()=>{
    check(!warning && lease.dedicated===true && account && home && context.pages().includes(home) &&
      context.pages().every(p=>p===home||p===owner||p===popup) &&
      await verify(home,account)===true,"session_changed");
  };
  const closeOwned=async()=>{
    if(popup && !popup.isClosed() && await popup.opener()===owner)await popup.close();
    if(owner && !owner.isClosed())await owner.close();
    if(guard)await context.unroute("**/*",guard);
    owner=popup=frame=view=identity=guard=null;
  };
  const assertSource=async first=>{
    await intact();
    check(owner && !owner.isClosed() && owner.url()===product && first===view &&
      same(identity,await owner.evaluate(readParent)) && frame.parentFrame()===owner.mainFrame() &&
      frame.url()===origin+"/prod/prodOptLst.phtml" && same(first.skus,await frame.evaluate(readSkus)),
      "source_changed");
  };
  async function openProduct(plan) {
    check(!owner && !popup && typeof verify==="function" && ["retail1","retail2"].includes(plan.group) &&
      /^[1-9]\d{4,8}$/.test(plan.goodsKey),"invalid_scope");
    await intact();
    const goodsKey=plan.goodsKey;
    product=origin+"/prod/prodInfo.phtml?mode=modify&opt_mode=modify&popup=Y&prod_id="+goodsKey;
    const allowed=u=>u.origin===mallOrigin && u.pathname==="/prod/prodMallOpt.phtml" &&
      u.searchParams.get("prod_id")===goodsKey && u.searchParams.get("s_cate_cd")===identity?.standard &&
      (u.searchParams.get("openerOrigin")===origin || u.searchParams.get("small_cd")===toss) &&
      [...u.searchParams].length===3 && !u.username && !u.password;
    owner=await context.newPage();
    owner.on("dialog",watch);
    // Only reads needed for this A4 screen are allowed during inspection.
    guard=async route=>{
      const req=route.request(),u=new URL(req.url());
      let p;
      try{p=req.frame().page();}catch{ /* First popup navigation. */ }
      if(p && p!==owner && p!==popup)return route.fallback();
      const method=req.method();
      if([origin,mallOrigin].includes(u.origin) && !u.username && !u.password) {
        if(method==="GET" && req.isNavigationRequest() && (req.url()===product || allowed(u)))return route.continue();
        if(method==="GET" && !req.isNavigationRequest() && ["stylesheet","script","font","image"].includes(req.resourceType()) &&
          /\.(?:js|css|png|jpg|gif|svg|woff2?)$/i.test(u.pathname))return route.continue();
        if(p===owner && u.origin===origin){
          if(["POST /prod/prodAttriLst.phtml","POST /inc/category_S_get_cate.phtml","GET /inc/prodGroup_get.phtml","GET /inc/origin_get.phtml"].includes(method+" "+u.pathname))return route.continue();
          if(u.pathname==="/prod/prodOptLst.phtml" && ["GET","POST"].includes(method) &&
              req.isNavigationRequest() && req.frame().parentFrame()===owner.mainFrame())return route.continue();
        }
      }
      if(method!=="GET" || req.isNavigationRequest())warning=true;
      return route.abort();
    };
    await context.route("**/*",guard);
    await owner.goto(product,{waitUntil:"domcontentloaded",timeout:12000});
    await owner.waitForFunction(()=>document.querySelector("#p_group1")?.value && document.querySelector("#standard_ctg_cd")?.value,
      null,{timeout:5500});
    identity=await owner.evaluate(readParent);
    check(owner.url()===product && identity.goodsKey===goodsKey && identity.partner===plan.partner &&
      identity.group===plan.profile+"번" && /^\d+(?:,\d+){0,4}$/.test(identity.standard) &&
      category(identity.category)===category(plan.category) && identity.option==="Y" && identity.additional==="N",
      "product_binding");
    const frames=owner.frames().filter(f=>f.parentFrame()===owner.mainFrame() && f.url()===origin+"/prod/prodOptLst.phtml");
    check(frames.length===1,"option_frame");
    frame=frames[0];
    await frame.waitForSelector("tr[id^=opt_del_opt_]",{timeout:5000});
    const skus=await frame.evaluate(readSkus);
    check(skus.length===plan.options.length && !warning,"option_count");
    const button=owner.locator('input[type=button][name="opt_mall_rgst"][value="쇼핑몰 옵션"]:visible');
    check(await button.count()===1,"mall_button");
    [popup]=await Promise.all([owner.waitForEvent("popup",{timeout:7000}),button.click({timeout:4000})]);
    popup.on("dialog",watch);
    await popup.waitForLoadState("domcontentloaded",{timeout:7000});
    check(allowed(new URL(popup.url())) && await popup.opener()===owner && !warning,"popup_binding");
    const arg={goodsKey,standard:identity.standard};
    const coupang=(await popup.evaluate(mallPopup,{...arg,mall:cp})).options;
    await popup.locator("select#small_cd").selectOption({label:"토스쇼핑"},{timeout:3500});
    await popup.waitForURL(u=>allowed(u)&&u.searchParams.get("small_cd")===toss,{waitUntil:"load",timeout:8000});
    const result=await popup.evaluate(mallPopup,{...arg,mall:toss});
    await intact();
    view={session,readId:randomUUID(),goodsKey,partner:identity.partner,group:plan.group,
      category:plan.category,tossCategory:result.options.category,fields:result.fields,skus,
      mall:toss,coupang,toss:result.options,complete:true,allStatuses:true};
    return view;
  }
  async function combineToss(first,fields,desired) {
    await assertSource(first);
    check(await popup.opener()===owner && same(fields,desired.fields),"wrong_opener");
    const result=await popup.evaluate(mallPopup,{mall:toss,goodsKey:first.goodsKey,standard:identity.standard,
      draft:desired,skus:first.skus});
    await assertSource(first);
    return {...result.options,session,opener:first.readId,goodsKey:first.goodsKey};
  }
  return {openProduct,combineToss,closeOwned,canSave,
    async savePopup(first,draft){
      await assertSource(first);
      check(canSave && !posted && draft.opener===first.readId && draft.session===session &&
        await popup.opener()===owner,"write_not_authorized");
      const fresh=await popup.evaluate(mallPopup,{mall:toss,goodsKey:first.goodsKey,standard:identity.standard,review:true});
      check(!fresh.options.saved && same({...fresh.options,session,opener:first.readId,goodsKey:first.goodsKey},draft) &&
        same(fresh.fields,first.fields) && !warning,"draft_changed");
      posted=true;
      return writer.savePopup({owner,popup,first,draft,standard:identity.standard});
    },
    async reopenProduct(plan){await closeOwned();return openProduct(plan);}
  };
}

// The launcher supplies the bounded save capability only after a no-send
// persistence test. A read-only lease must never consume a real upload job.
export async function processLeasedUpload(config,lease,request){
  const a4=createA4(lease);
  if(!a4.canSave || lease.dedicated!==true || !lease.account ||
    typeof lease.verify!=="function" || await lease.verify(lease.home,lease.account)!==true)return "save_unverified";
  return processRetailQueue(config,a4,request);
}
