import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import {execFileSync} from "node:child_process";
import {createRequire} from "node:module";
import {zipSync,strToU8,unzipSync,strFromU8} from "fflate";

const tools=createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser","package.json"));
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"dome-local-"));
const ssl=process.platform==="win32" && fs.existsSync("C:/Program Files/Git/usr/bin/openssl.exe") ?
  "C:/Program Files/Git/usr/bin/openssl.exe":"openssl";
execFileSync(ssl,["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost",
  "-keyout",path.join(tmp,"key"),"-out",path.join(tmp,"cert")],{stdio:"ignore",env:{...process.env,OPENSSL_CONF:os.devNull}});
const ops="commerce-os-ops-center.vercel.app",shop="kt.shopling.co.kr";
const link={id:"3377209",key:"121080",mall:"SMALL_00069",account:"fixture",code:"64626599"};
const item={link,group:"도매1",sourceCode:"BCE5-1f",cloneCode:"BCE5-1f_DOME_121080"};
let state="copy",wrong=false,lost=false, copies=0, uploads=0, exports=0;
const claimed=new Set(), unexpected=[];
const col=(k,r,v)=>'<c r="'+k+r+'" t="s"><v>'+v+'</v></c>';
function workbook() {
  const shared=["연동코드","샵플링상품코드","쇼핑몰자사상품코드",link.mall,link.account,link.code,link.key,item.sourceCode];
  return Buffer.from(zipSync({"xl/sharedStrings.xml":strToU8("<sst>"+shared.map(x=>"<si><t>"+x+"</t></si>").join("")+"</sst>"),
    "xl/worksheets/sheet1.xml":strToU8("<worksheet><sheetData><row r=\"1\">"+col("A",1,0)+col("F",1,1)+col("S",1,2)+
      "</row><row r=\"2\"><c r=\"A2\"><v>"+link.id+"</v></c>"+col("B",2,3)+col("C",2,4)+col("E",2,5)+col("F",2,6)+col("R",2,7)+"</row></sheetData></worksheet>")}));
}
const server=https.createServer({key:fs.readFileSync(path.join(tmp,"key")),cert:fs.readFileSync(path.join(tmp,"cert"))},async(req,res)=>{
  const u=new URL(req.url,"https://"+req.headers.host);
  const chunks=[];for await(const c of req)chunks.push(c);const raw=Buffer.concat(chunks);
  const html=s=>{res.setHeader("content-type","text/html; charset=utf-8");res.end(s);};
  try {
    if(u.pathname==="/favicon.ico") {res.writeHead(404);return res.end();}
    if(u.host===ops && u.pathname==="/china-order-manager") return html("<body>OPS fixture</body>");
    if(u.host===ops && u.pathname.endsWith("/dome-split/local")){
      const b=JSON.parse(raw);let permitted=false;
      assert.equal(b.linkId,link.id);
      if(b.action==="claim" && b.phase===state && !claimed.has(state)){claimed.add(state);permitted=true;}
      res.setHeader("content-type","application/json");
      return res.end(JSON.stringify({...item,state,clone:state==="copy"?"":"900001",permitted,pending:!permitted && claimed.has(state)}));
    }
    if(u.host!==shop)throw Error("unexpected host "+u.host+u.pathname);
    if(u.pathname==="/prod/prodInfo.phtml"){
      const copy=u.searchParams.get("mode")==="copy";
      return html('<form name=frm><table><tr><td>'+(copy?'원상품코드':'샵플링상품코드')+'</td><td>'+link.key+'</td></tr><tr><td>자사상품코드</td><td><input name=ptn_goods_cd value="'+item.sourceCode+'"><input type=button value="중복확인" onclick="chk_ptn_goods_cd()"></td></tr></table><select id=p_group1><option value="">대분류</option><option value="A" '+(copy?'':'selected')+'>도매1번</option></select><input type=button value="저장" onclick="check_submit(frm);"></form><script>function chk_ptn_goods_cd(){alert("사용 가능한 코드입니다.")}function check_submit(f){if(confirm("저장하시겠습니까?"))fetch("/fixture-copy",{method:"POST",body:f.ptn_goods_cd.value+"|"+document.querySelector("#p_group1").value})}</script>');
    }
    if(u.pathname==="/fixture-copy"){assert.equal(raw.toString(),item.cloneCode+"|A");copies++;if(!lost)state="map";return res.end("ok");}
    if(u.pathname==="/prodlinkage/goods_prod_mapping_list.phtml"){
      const search=req.method==="POST";
      const tr=search?'<tr>'+["",'<input type=checkbox name="chk[]" value="'+link.id+'">',"도매꾹",wrong?"wrong-account":link.account,link.key,"","","",link.code].map(v=>"<td>"+v+"</td>").join("")+'</tr>':'';
      return html('<iframe name="excel"></iframe><form name="frm" method="POST"><select name=srch_tp><option value=F>연동번호</option></select><input name=srch_txt><input type=checkbox name=all_srch_no_term_btn><input id=search type=button value="검색" onclick="this.form.submit()"><select name=srch_scale><option value=chk>선택정보</option></select><table>'+tr+'</table><input type=button value="EXCEL 저장" onclick="document.querySelector(\'#modal\').hidden=false"><div id=modal hidden><select name=exl_prvcy_reason_s><option value=D>연동상품관리</option></select><button type=button onclick="const f=this.form;f.target=\'excel\';f.action=\'/prodlinkage/fixture-export\';f.submit()">다운로드</button></div></form>');
    }
    if(u.pathname==="/prodlinkage/fixture-export"){
      const q=new URLSearchParams(raw.toString());assert.deepEqual(q.getAll("chk[]"),[link.id]);assert.equal(q.get("exl_prvcy_reason_s"),"D");
      exports++;res.writeHead(200,{"content-disposition":'attachment; filename="links.xlsx"',"content-type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});return res.end(workbook());
    }
    if(u.pathname==="/prodlinkage/goods_prod_mapping_upload.phtml")return html('<form name=frm method=post enctype="multipart/form-data" action="goods_prod_mapping_bulk_action.phtml"><input type=file name=prodFile><input type=button value="저장" onclick="frm_submit();"></form><script>function frm_submit(){if(confirm("저장하시겠습니까?"))document.frm.submit()}</script>');
    if(u.pathname==="/prodlinkage/goods_prod_mapping_bulk_action.phtml"){
      const start=raw.indexOf(Buffer.from("PK\x03\x04","latin1")),end=raw.indexOf(Buffer.from("PK\x05\x06","latin1"),start);
      assert.ok(start>0 && end>start);const pkg=unzipSync(raw.subarray(start,end+22));
      assert.match(strFromU8(pkg["xl/worksheets/sheet1.xml"]),/<c r="F2" t="inlineStr"><is><t>900001<\/t>/);
      uploads++;state="ready";return html("완료");
    }
    if(u.pathname!=="/favicon.ico")unexpected.push(u.pathname);
    res.writeHead(404);res.end();
  } catch(e){unexpected.push(String(e));res.writeHead(500);res.end();}
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const port=server.address().port, ext=path.resolve("public/shopling-a21-price-option-resend");
let ctx;
try {
  ctx=await tools("playwright").chromium.launchPersistentContext(path.join(tmp,"profile"),{channel:"chromium",headless:true,
    ...(process.env.RECEIPT_QA_CHROME?{executablePath:process.env.RECEIPT_QA_CHROME}:{}),
    args:["--load-extension="+ext,"--disable-extensions-except="+ext,"--ignore-certificate-errors","--no-proxy-server","--disable-background-networking",
      "--host-resolver-rules=MAP "+ops+":443 127.0.0.1:"+port+",MAP "+shop+":443 127.0.0.1:"+port+",MAP * 127.0.0.1"]});
  ctx.on("dialog",()=>{}); // The extension owns its native dialogs.
  const page=ctx.pages()[0];
  await page.goto("https://"+ops+"/china-order-manager");
  const send=()=>page.evaluate(({link})=>new Promise((resolve,reject)=>{
    const id=crypto.randomUUID(),timer=setTimeout(()=>reject(Error("OPS bridge timeout")),70000);
    function receive(e){if(e.data?.requestId===id && e.data.direction==="response"){
      clearTimeout(timer);window.removeEventListener("message",receive);resolve(e.data.response);}}
    window.addEventListener("message",receive);
    window.postMessage({channel:"commerce-os-monthly-price-v1",direction:"request",requestId:id,command:"DOME_SPLIT_LOCAL",
      payload:{draftId:"fixture",month:"2026-11",linkId:link.id,expectedKey:link.key,ticket:{}}},location.origin);
  }),{link});
  const good=await send();assert.equal(good.report?.state,"ready",JSON.stringify(good));
  assert.equal((await send()).report?.state,"ready");assert.deepEqual([copies,exports,uploads],[1,1,1]);
  state="map";wrong=true;claimed.clear();
  const mismatched=await send();assert.equal(mismatched.report?.state,"held");assert.deepEqual([exports,uploads,claimed.size],[1,1,0]);
  state="copy";wrong=false;lost=true;
  assert.equal((await send()).report?.state,"held");assert.equal((await send()).report?.state,"held");
  assert.deepEqual([copies,exports,uploads],[2,1,1]);assert.deepEqual(unexpected,[]);
  console.log("Local Chrome extension: copy, selected native workbook download, single F-cell upload, readback, wrong-account block, lost-receipt replay and zero market transmissions verified.");
} finally {
  if(ctx)await ctx.close();
  server.closeAllConnections();await new Promise(r=>server.close(r));
  fs.rmSync(tmp,{recursive:true,force:true});
}
