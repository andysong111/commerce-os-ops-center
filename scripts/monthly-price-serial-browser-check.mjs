import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import path from "node:path";
import {planMarketRows,serialCursor} from "../src/lib/receiptSerialFlow.ts";
const tools=createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser","package.json"));
const {chromium}=tools("playwright");
const assets="public/shopling-a21-price-option-resend/";
const worker=await readFile(assets+"receipt-serial.js","utf8");
const list=await readFile(assets+"content-a21.js","utf8");
const browser=await chromium.launch({headless:true,...(process.env.RECEIPT_QA_CHROME?{executablePath:process.env.RECEIPT_QA_CHROME}:{})});
const context=await browser.newContext(), pages=new Map(), tabs=new Map(), persisted={},dataKey="120122";
const links=Array.from({length:401},(_,i)=>({id:String(3374932+i),key:dataKey,mall:"SMALL_00116",label:"셀파"}));
let serial=0, submits=0, lastResult=0, current, mode, owner, receipts=[];
const opened=[],session={};
let targetCreated;
async function page(id,url,html,opener){
  const p=await context.newPage();await p.route("**/*",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:html}));await p.goto(url);
  pages.set(id,p);tabs.set(id,{id,url,status:"complete",openerTabId:opener});
  await p.evaluate(()=>{window.chrome={runtime:{onMessage:{addListener(){}},sendMessage:async()=>({ok:false})}};});
  return p;
}
const inputHtml='<form><input type="checkbox" id="all_srch_no_term_btn"><select><option>50</option><option>500</option></select><select name="tsmt_sale_price_tp"><option value="E">쇼핑몰별 판매가</option></select><table><tr><td>검색항목</td><td><select><option>샵플링상품코드</option><option>상품연동번호</option></select><input type="text"><button type="button">검색</button></td></tr></table></form><button id="open">상품 수정전송</button><section></section>';
const header='<tr><td>상품연동번호</td><td>쇼핑몰명<br>로그인ID</td><td>샵플링상품코드</td></tr>';
const resultHeader='<tr><td>NO.</td><td>상품연동코드</td><td>상품번호</td><td>쇼핑몰상품코드</td><td>성공여부</td></tr>';
async function createList(){
  const id=++serial,url="https://kt.shopling.co.kr/prodlinkage/goods_prod_join_list.phtml",p=await page(id,url,inputHtml);
  await p.addScriptTag({content:list});
  await p.exposeFunction("openReceipt",async(ids)=>{
    opened.push(ids);const pid=++serial;
    const radio=(name,v,text)=>'<label><input type="radio" name="'+name+'" value="'+v+'">'+text+'</label>';
    const general=["item_nm","price","ctg","img","fee","desc","keyword","paysvc","dlvyinfo"];
    const popupHtml=radio("modify_tp","goods_normal","일반내용수정")+radio("modify_tp","goods_stock","옵션송신")+radio("modify_tp","status","상품판매상태송신")+
      '<table><tr><td>판매중</td><td>'+radio("sale","B","선택")+'</td></tr></table>'+radio("trsmt_env_mody_opt","1","옵션송신")+
      general.map(field=>radio("trsmt_env_mody_"+field,"Y","수정")+radio("trsmt_env_mody_"+field,"","수정안함")).join("")+
      '<input type="hidden" name="tsmt_sale_price_tp" value="E">'+ ids.map(v=>'<input type="hidden" name="prod_join_chk[]" value="'+v+'">').join("");
    const popup=await page(pid,"https://kt.shopling.co.kr/prodlinkage/goods_mallMdfy_trsmt.phtml",popupHtml,id);
    await popup.exposeFunction("fixtureSubmit",async(actualMode,selected)=>{
      assert.equal(actualMode,mode);assert.deepEqual(selected,ids);
      lastResult=++serial;
      const resultUrl=mode==="PRICE"?"https://oapi7.shopling.co.kr/prod_a/prod_modify_trsmt.phtml":"https://oapi4.shopling.co.kr/prod_a/prod_status_trsmt.phtml";
      const rp=await page(lastResult,resultUrl,"<body></body>",pid);
      await targetCreated({sourceTabId:pid,sourceFrameId:0,tabId:lastResult});
      tabs.get(lastResult).openerTabId=undefined;
      tabs.delete(pid); // Native form closes after creating the result window.
      await rp.evaluate(({header,selected})=>{document.body.innerHTML="<table>"+header+selected.map((id,i)=>"<tr><td>1</td><td>"+id+"</td><td>120122</td><td>x</td><td>"+(i?"판매중성공":"판매중실패")+"</td></tr>").join("")+"</table>";},{header:resultHeader,selected});submits++;
    });
    await popup.evaluate(()=>{
      window.goods_mallMdfy_submit_sp=()=>{
        const check=name=>document.querySelector('input[name="'+name+'"]:checked')?.value;
        const mode=({goods_normal:"PRICE",goods_stock:"OPTION",status:"STATUS_SELLING"})[check("modify_tp")];
        if(mode==="PRICE" && check("trsmt_env_mody_price")!=="Y" || mode==="OPTION" && check("trsmt_env_mody_opt")!=="1" || mode==="STATUS_SELLING" && check("sale")!=="B")throw Error("invalid controls");
        if(window.confirm("수정전송 할 상품을 선택하셨습니까?"))void window.fixtureSubmit(mode,[...document.getElementsByName("prod_join_chk[]")].map(r=>r.value));
      };
    });
    for(const file of ["main-a21-v0524.js","monthly-status-main-v053.js","monthly-status-popup-v053.js","content-a21-v0522.js"])
      await popup.addScriptTag({content:await readFile(assets+file,"utf8")});

  });
  await p.evaluate(({header,links})=>{
    HTMLFormElement.prototype.submit=function(){
      const field=this.querySelector("input[type=text]");
      const byKey=this.querySelector("td select").value==="샵플링상품코드";
      const selected=links.filter(r=>field.value.split(",").includes(byKey?r.key:r.id));
      document.querySelector("section").innerHTML="총 조회수 : "+selected.length+"건<table>"+header+selected.map(r=>'<tr><td><input type="checkbox" name="prod_join_chk[]" value="'+r.id+'"></td><td>셀파<br>account</td><td><a>'+r.key+'</a></td></tr>').join("")+"</table>";
    };
    document.getElementById("open").onclick=()=>window.openReceipt([...document.querySelectorAll('input[name="prod_join_chk[]"]:checked')].map(el=>el.value));
  },{header,links});
  return tabs.get(id);
}
const chrome={storage:{session:{
 get:async keys=>Object.fromEntries([].concat(keys).map(k=>[k,session[k]])),
 set:async body=>Object.assign(session,body),remove:async keys=>keys.forEach(k=>delete session[k])
 },local:{get:async keys=>Object.fromEntries([].concat(keys).map(k=>[k,structuredClone(persisted[k])])),set:async body=>Object.assign(persisted,structuredClone(body)),remove:async keys=>keys.forEach(k=>delete persisted[k])}},
 tabs:{create:createList,get:async id=>tabs.get(id),query:async()=>Array.from(tabs.values()),remove:async id=>{tabs.delete(id);await pages.get(id)?.close();}},
 webNavigation:{onCommitted:{addListener(){}},onCreatedNavigationTarget:{addListener:f=>{targetCreated=f;}},getAllFrames:async({tabId})=>[{frameId:0,documentId:"doc-"+tabId,url:tabs.get(tabId).url}]},
 scripting:{executeScript:async({target,func,args=[]})=>[{frameId:0,result:await pages.get(target.tabId).evaluate(({source,args})=>(0,eval)("("+source+")")(...args),{source:func.toString(),args})}]}};
const state=()=>({done:false,priorTransmission:false,serialActive:true,scope:"s",next:current.stage,serial:{batch:serialCursor(current,receipts).batch,owner}});
function boot(){return vm.runInNewContext(worker+"\nreceiptSerial",{chrome,URL,URLSearchParams,fetch:async()=>({ok:true,json:async()=>state()}),loadState:async()=>null,setTimeout,console});}
try{
  let dispatch=boot();
  const scanned=await dispatch("SERIAL_SCAN",{ids:[dataKey]});assert.equal(scanned.rows.length,401);
  for(const stage of ["parent","options","price","pricedOptions"]){
    mode={parent:"STATUS_SELLING",options:"OPTION",price:"PRICE",pricedOptions:"OPTION"}[stage];
    current=planMarketRows(stage,"s",[{keys:[dataKey],malls:[]}],stage==="parent"?links:links.slice(0,1));receipts=[];
    while(serialCursor(current,receipts).batch){
      const batch=serialCursor(current,receipts).batch, payload={token:batch.token,owner:"browser",scope:"s",fresh:true};
      owner=null;await dispatch("SERIAL_INIT",payload);owner="browser";
      const before=submits;
      for(let i=0;i<30 && submits===before;i++){await dispatch("SERIAL_POLL",payload);await new Promise(r=>setTimeout(r,80));}
      assert.equal(submits,before+1);
      assert.equal((await dispatch("SERIAL_POLL",payload)).state,"WAITING","no terminal footer");
      if(stage==="price"){
        const saved=persisted["receipt-serial-v1:"+payload.token];
        saved.resultSince=Date.now()-121000;
        for(const key of Object.keys(session))delete session[key];
        const review=await dispatch("SERIAL_RESULT",payload);
        assert.equal(review.state,"RESULT_REVIEW","orphaned partial receipt enters visible review after deadline");
        assert.equal(submits,before+1);
      }
      dispatch=boot(); // simulate a suspended worker after the only submit
      assert.equal((await dispatch("SERIAL_POLL",payload)).state,stage==="price"?"RESULT_REVIEW":"WAITING");
      const resultPage=pages.get(lastResult);
      await resultPage.evaluate(stage=>{const h=document.createElement("h2");h.textContent=({parent:"상품상태 변경",price:"상품 수정",options:"상품 옵션 수정",pricedOptions:"상품 옵션 수정"})[stage]+" 전송이 완료되었습니다.";document.body.append(h);},stage);
      if(stage==="price"){
        const pin=persisted["receipt-serial-child:"+payload.token+":"+lastResult];
        const original=pin.documentId;
        pin.documentId="other-document";
        assert.equal((await dispatch("SERIAL_RESULT",payload)).state,"RESULT_REVIEW","identical content in unbound document cannot complete");
        pin.documentId=original;
      }
      const done=await dispatch("SERIAL_POLL",payload);assert.equal(done.state,"DONE");
      assert.equal((await dispatch("SERIAL_POLL",payload)).state,"DONE");assert.equal(submits,before+1);
      receipts.push({type:"serialResult",token:batch.token,receipt:JSON.parse(JSON.stringify(done.receipt))});
    }
  }
  // November legacy checkpoint: the original price popup itself navigated to oapi7.
  const token="d".repeat(64), popup=338637262;
  const legacy={token,popup,frame:0,stage:"price",phase:"result",oneProduct:true,
    rows:[{id:"3342354",key:"115146",code:"45968279"}]};
  persisted["receipt-serial-v1:"+token]=legacy;
  const result=await page(popup,"https://oapi7.shopling.co.kr/prod_a/prod_modify_trsmt.phtml",
    "<table>"+resultHeader+"<tr><td>1</td><td>3342354</td><td>115146</td><td>other</td><td>성공</td></tr></table><h2>상품 수정 전송이 완료되었습니다.</h2>");
  assert.equal((await dispatch("SERIAL_RESULT",{token})).state,"WAITING","wrong listing cannot close a legacy run");
  await result.getByText("other",{exact:true}).evaluate(el=>el.textContent="45968279");
  const recovered=await dispatch("SERIAL_RESULT",{token});
  assert.equal(recovered.state,"DONE");
  assert.equal(recovered.receipt.popup,popup);
  assert.deepEqual(JSON.parse(JSON.stringify(recovered.receipt.rows)),[{id:"3342354",outcome:"success"}]);
  assert.deepEqual(opened.map(ids=>ids.length),[200,200,1,1,1,1]);assert.equal(submits,6);
  console.log("PASS · real A21 list, 401 rows in 200/200/1, original oapi4/oapi7 result footer and document pin, market rejection, restart without replay, ordered parent/option/price/option");
}finally{await browser.close();}
