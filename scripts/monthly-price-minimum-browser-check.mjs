import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import vm from "node:vm";

const tools = createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser","package.json"));
const browser=await tools("playwright").chromium.launch({headless:true,...(process.env.RECEIPT_QA_CHROME ? {executablePath:process.env.RECEIPT_QA_CHROME} : {})});
const origin="https://kt.shopling.co.kr";
const host=await browser.newContext();
const tabs=new Map(), saved=new Map(), changes=[], alarms=new Map();
let nextId=40, current=50, mapped="11344", alarmHandler, now=Date.now(), receiptChecks=0;
const receipt={token:"2".repeat(64),stage:"price",rows:[{id:"3346725",key:"116552",mall:"SMALL_00069",code:"47924506",account:"everysale999",expectedPrice:80}]};

const listeners=new Set(), prompts=new Map(), watched=new Set();
let acceptedSaves=0;
const ctl={setTimeout, navigator:{locks:{request:async(_,f)=>f()}}, Date:{now:()=>now},
  receiptSerial:async(cmd,p)=>{assert.equal(cmd,"SERIAL_RESULT");assert.equal(p.token,receipt.token);receiptChecks++;},
  chrome:{debugger:{
    attach:async ({tabId})=>{assert.ok(tabs.get(tabId)?.url.endsWith("pInfo_SMALL_00069.php"));watched.add(tabId);},
    detach:async ({tabId})=>watched.delete(tabId),
    onEvent:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},
    sendCommand:async({tabId},method,p)=>{
      assert.ok(watched.has(tabId));
      if(method==="Page.enable") return;
      assert.equal(method,"Page.handleJavaScriptDialog");assert.equal(p.accept,true);
      const dialog=prompts.get(tabId);assert.equal(dialog.message(),"저장하시겠습니까?");
      await dialog.accept();acceptedSaves++;
    }},storage:{local:{set:async(obj)=>Object.entries(obj).forEach(([k,v])=>saved.set(k,structuredClone(v))),
    get:async k=>({[k]:structuredClone(saved.get(k))})}},
    alarms:{get:async k=>alarms.get(k),create:async(k,o)=>alarms.set(k,o),clear:async k=>alarms.delete(k),onAlarm:{addListener:f=>{alarmHandler=f;}}},
    scripting:{executeScript:async({target,func,args})=>{const t=tabs.get(target.tabId);if(!t)throw Error("tab closed");
      const result=await t.page.evaluate(({fn,a})=>Function("return ("+fn+")")()(...a),{fn:func.toString(),a:args});return [{result}];}},
    tabs:{create:async({url})=>open(url),get:async id=>{if(!tabs.has(id))throw Error("closed");return tabs.get(id);},
      query:async()=>Array.from(tabs.values()),remove:async id=>{const t=tabs.get(id);if(t){tabs.delete(id);await t.page.close();}}}}};
const code=await readFile(new URL("../public/shopling-a21-price-option-resend/silver-minimum.js",import.meta.url),"utf8");
function restart(){return vm.runInNewContext(code+"\nsilverMinimum",{...ctl});}
async function open(url,parent) {
  const page=await host.newPage(),id=++nextId;
  assert.equal(new URL(url).origin,origin);
  const t={page,id,url,openerTabId:parent};
  let html;
  if(url.includes("mapping_rgst")) html='<select><option selected>everysale999</option></select>도매꾹<table><tr><td>샵플링상품코드</td><td>116552</td></tr><tr><td>쇼핑몰상품코드</td><td>47924506</td></tr></table><input readonly name="pre_item_head1_idx" value="'+mapped+'">';
  else if(url.includes("list_basic")) {
    html='<select id="bw_mall_cd"><option>쇼핑몰선택</option><option value="SMALL_00069">도매꾹</option></select><input id="all_srch_no_term_btn" type="checkbox"><input type="button" value="검색" onclick="if(bw_mall_cd.value===\'SMALL_00069\' && all_srch_no_term_btn.checked) document.querySelector(\'table\').hidden=false"><table hidden><tr><td>11344</td><td>도매꾹<br>everysale999</td><td><input type=button value="수정" onclick="edit()"></td></tr><tr><td>13252</td><td>도매꾹<br>everysale999</td><td><input type=button value="수정" onclick="throw Error()"></td></tr></table>';
    await page.exposeFunction("edit",async()=>{await open(origin+"/preProd/SMALL_00069/pInfo_SMALL_00069.php",id);});
  } else {
    assert.ok(parent);
    html='<h2>도매꾹 쇼핑몰기본정보 [수정]</h2><h1>관리 정보 [11344]</h1><table><tr><td>[필수] 최소판매수량</td><td><input name="f_6" value="'+current+'"></td></tr></table><input name="other" value="kept"><input type=button value=" 저 장 " onclick="if(confirm(\'저장하시겠습니까?\')) save(document.querySelector(\'[name=f_6]\').value,document.querySelector(\'[name=other]\').value)">';
    page.on("dialog", dialog=>{
      prompts.set(id,dialog);
      for(const fn of listeners) fn({tabId:id},"Page.javascriptDialogOpening",{url,type:dialog.type(),message:dialog.message()});
    });
    await page.exposeFunction("save",async(value,other)=>{assert.equal(other,"kept");current=Number(value);changes.push(current);tabs.delete(id);});
  }
  await page.route("**/*",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:html}));await page.goto(url);tabs.set(id,t);return t;
}
try {
  let worker=restart();
  assert.equal(worker.matches({...receipt,rows:[{...receipt.rows[0],account:"sns@276588"}]}),false);
  await worker.prepare(receipt);
  assert.deepEqual(changes,[63]);
  await worker.prepare(receipt);
  assert.deepEqual(changes,[63]);
  await worker.beforeSubmit(receipt);
  await assert.rejects(()=>worker.prepare(receipt),/기존 은세척천 송신/);
  worker=restart();
  await alarmHandler({name:"restore-silver-minimum-11344-v1"});
  await new Promise(r=>setTimeout(r,80));
  assert.equal(receiptChecks,1);assert.equal(current,63);
  const proof=await worker.finish(receipt);
  assert.equal(proof.restored,50);assert.deepEqual(changes,[63,50]);
  await worker.finish(receipt);
  await assert.rejects(()=>worker.prepare(receipt),/기한 종료/);
  assert.deepEqual(changes,[63,50]);
  const other = {...receipt,token:"4".repeat(64)};
  await worker.prepare(other);
  now += 130000;
  await alarmHandler({name:"restore-silver-minimum-11344-v1"});
  for(let i=0; i<100 && saved.get("silver-minimum-11344-v1").phase!=="restored"; i++) await new Promise(r=>setTimeout(r,50));
  assert.equal(saved.get("silver-minimum-11344-v1").phase,"restored");
  assert.equal(current,50);assert.deepEqual(changes,[63,50,63,50]);
  current=80;
  await assert.rejects(()=>worker.prepare({...receipt,token:"3".repeat(64)}),/원래 최소판매수량 50/);
  assert.deepEqual(changes,[63,50,63,50]);
  assert.equal(acceptedSaves,4);
  console.log("silver cloth A15 50 → 63 → original receipt → 50, restart, exact binding and duplicate protection passed");
} finally { await browser.close(); }
