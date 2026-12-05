import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import {createRequire} from "node:module";
const require = createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser","package.json"));
const browser = await require("playwright").chromium.launch({headless:true,
  ...(process.env.RECEIPT_QA_CHROME ? {executablePath:process.env.RECEIPT_QA_CHROME} : {})});
const source = fs.readFileSync("public/shopling-a21-price-option-resend/supplier-editor.js","utf8");
try {
  const context = await browser.newContext();
  const sender={tab:{id:1},documentId:"ops-doc",frameId:0};
  const forms=new Map(), products=new Map(), claimed=new Set(), saves=[];
  const listeners=new Set();
  let next=9, pendingDialog, unexpected=0, claims=0, mode="normal";
  const ops=await context.newPage();
  const opsUrl="https://commerce-os-ops-center.vercel.app/china-order-manager";
  await context.route("**/*",async route=>{
    const u=new URL(route.request().url());
    if(u.href===opsUrl) return route.fulfill({body:"OPS QA"});
    if(u.origin==="https://commerce-os-ops-center.vercel.app" && u.pathname.endsWith("/receipt-universe/supplier-editor")) {
      const {linkId,action}=route.request().postDataJSON();
      const item=products.get(linkId);
      let state=item.current===item.after?"confirmed":claimed.has(linkId)?"pending":"ready";
      if(action==="claim" && state==="ready") {claimed.add(linkId);claims++;state="permitted";}
      return route.fulfill({json:{key:item.key,before:item.before,after:item.after,group:"도매1",state}});
    }
    if(u.origin==="https://kt.shopling.co.kr" && u.pathname==="/prod/prodInfo.phtml"){
      const key=u.searchParams.get("prod_id"), item=products.get(key);
      const html='<select id="p_group1"><option>도매1번</option></select><table><tr><td>샵플링상품코드</td><td>'+
        (mode==="wrong product"?"111111":key)+' ( 원상품코드 : 117409 )</td></tr><tr><td>자사상품코드</td><td>'+
        '<input type="text" name="ptn_goods_cd" value="'+item.current+'"><input type="button" value="중복확인" onclick="checkCode()"></td></tr>'+
        '<tr><td>상품명</td><td><input type="text" value="fixture"><input type="button" value="중복확인" onclick="wrong()"></td></tr></table>'+
        '<input type="button" value="저장" onclick="check_submit(frm);"><script>const frm={};function wrong(){throw Error("wrong control")}'+
        'function checkCode(){alert('+JSON.stringify(mode==="duplicate"?"이미 사용 중입니다.":"사용 가능한 코드입니다.")+')}'+
        'function check_submit(){if(confirm("상품정보를 수정하시겠습니까?"))markSave(document.querySelector("[name=ptn_goods_cd]").value)}</script>';
      return route.fulfill({contentType:"text/html; charset=utf-8",body:html});
    }
    unexpected++;return route.abort();
  });
  await ops.goto(opsUrl);
  const chrome={
    tabs:{
      async create({url,active}) {
        assert.equal(active,false);const id=next++,p=await context.newPage(), key=new URL(url).searchParams.get("prod_id");
        await p.exposeFunction("markSave",value=>{
          saves.push(key);
          if(mode!=="lost")products.get(key).current=value;
        });
        p.on("dialog",d=>{
          pendingDialog=d;
          for(const cb of listeners)cb({tabId:id},"Page.javascriptDialogOpening",{type:d.type(),message:d.message(),url:p.url()});
        });
        await p.goto(url);forms.set(id,p);return {id};
      },
      async get(id){const p=forms.get(id);if(!p)throw Error("closed");return {id,url:p.url(),status:"complete"};},
      async remove(id){const p=forms.get(id);assert.ok(p);forms.delete(id);await p.close();},
    },
    webNavigation:{async getFrame({tabId,frameId}){assert.equal(frameId,0);return {url:forms.get(tabId).url(),documentId:"doc-"+tabId};}},
    scripting:{async executeScript({target,func,args}) {
      const p=target.tabId===1?ops:forms.get(target.tabId);
      assert.deepEqual(Array.from(target.documentIds),[target.tabId===1?"ops-doc":"doc-"+target.tabId]);
      const result=await p.evaluate(({code,args})=>(0,eval)("("+code+")")(...args),{code:func.toString(),args});
      return [{result,documentId:target.documentIds[0]}];
    }},
    debugger:{async attach(){},async detach(){},onEvent:{addListener(cb){listeners.add(cb)},removeListener(cb){listeners.delete(cb)}},
      async sendCommand(target,cmd,params){if(cmd==="Page.handleJavaScriptDialog")await (params.accept?pendingDialog.accept():pendingDialog.dismiss());}},
  };
  const editor=vm.runInNewContext(source+"\nsupplierEditor",{chrome,URL,setTimeout,clearTimeout,Date,console,Promise});
  const run=linkId=>editor.run(sender,{draftId:"test-draft",month:"2026-11",jobId:"test",linkId,expectedKey:linkId,ticket:{}});
  const goods=["117412","117413","117419","118791","118794","118796","118800","120583","120584","120586","120597","120598","120600"];
  for(const [i,key] of goods.entries()) products.set(key,{key,before:"BAB5-1("+i+")",current:"BAB5-1("+i+")",after:"BAB5-1_"+i});
  for(const key of goods){assert.equal((await run(key)).state,"confirmed");assert.equal(forms.size,0);}
  assert.deepEqual(saves,goods);
  assert.equal((await run(goods[0])).state,"confirmed");assert.equal(claims,13);
  const failing="123456";products.set(failing,{key:failing,current:"BAA1-1(1)",before:"BAA1-1(1)",after:"BAA1-1_1"});
  for(mode of ["duplicate","wrong product"]){assert.equal((await run(failing)).state,"held");assert.equal(claims,13);}
  mode="lost";assert.equal((await run(failing)).state,"held");assert.equal(saves.length,14);
  assert.equal((await run(failing)).state,"held");assert.equal(saves.length,14);
  assert.equal(forms.size,0);assert.equal(unexpected,0);
  console.log("A4 fixture: 13 unique native saves independently verified, duplicates and wrong product blocked, uncertain save never repeated, zero marketplace requests.");
} finally { await browser.close(); }
