/* global chrome, loadState, silverMinimum */
const receiptSerial = (() => {
  const root="https://commerce-os-ops-center.vercel.app";
  const listPath="/prodlinkage/goods_prod_join_list.phtml";
  const popupPath="/prodlinkage/goods_mallMdfy_trsmt.phtml";
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const key=token=>"receipt-serial-v1:"+token;
  const read=async token=>(await chrome.storage.local.get(key(token)))[key(token)];
  const save=s=>chrome.storage.local.set({[key(s.token)]:s});
  const originKey=id=>"receipt-serial-origin:"+id;
  const childKey=(token,id)=>"receipt-serial-child:"+token+":"+id;
  const reviewAfter=120_000;
  const hostOK=url=>{try{return ["https://kt.shopling.co.kr","https://a.shopling.co.kr"].includes(new URL(url).origin);}catch{return false;}};
  const resultHost=url=>{try{return hostOK(url) || ["https://oapi4.shopling.co.kr","https://oapi5.shopling.co.kr","https://oapi7.shopling.co.kr"].includes(new URL(url).origin);}catch{return false;}};
  async function pinResult(tabId,documentId,url){
    if(!documentId || !resultHost(url))return;
    const pending=originKey("child:"+tabId);
    const links=await chrome.storage.session.get([pending,originKey(tabId)]);
    const source=links[originKey(tabId)];
    const link=links[pending] || (source && {token:source.token,popup:tabId,frame:source.frame});
    if(!link)return;
    await chrome.storage.local.set({[childKey(link.token,tabId)]:{...link,documentId}});
  }
  // Record both the native parent/frame and the resulting document. A tab number alone may be reused.
  chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({sourceTabId,sourceFrameId,tabId})=>{
    const k=originKey(sourceTabId), origin=(await chrome.storage.session.get(k))[k];
    if(!origin || origin.frame!==sourceFrameId)return;
    const link={token:origin.token,popup:sourceTabId,frame:sourceFrameId};
    await chrome.storage.session.set({[childKey(origin.token,tabId)]:true,[originKey("child:"+tabId)]:link});
    const frames=await chrome.webNavigation.getAllFrames({tabId}).catch(()=>[]);
    for(const f of frames || [])if(f.frameId===0)await pinResult(tabId,f.documentId,f.url);
  });
  chrome.webNavigation.onCommitted.addListener(async ({tabId,frameId,documentId,url})=>{
    if(frameId===0)await pinResult(tabId,documentId,url);
  });
  const isPath=(url,path)=>hostOK(url) && new URL(url).pathname.toLowerCase()===path.toLowerCase();
  async function tab(id){return Number.isInteger(id)?chrome.tabs.get(id).catch(()=>null):null;}
  async function canonical(p){
    const url=new URL("/api/china-order-manager/manual-transmission",root);
    url.search=new URLSearchParams({draftId:p.draftId,month:p.month,minimumProtocol:"1"}).toString();
    const response=await fetch(url,{credentials:"include",cache:"no-store"});
    if(!response.ok)throw Error("발주차시 송신 상태를 읽을 수 없습니다.");
    const v=await response.json();
    if(v.done || v.priorTransmission || !v.serialActive || v.scope!==p.scope || !["parent","options","price","pricedOptions"].includes(v.next))throw Error("송신 대상 차시 또는 단계가 변경되었습니다.");
    return v;
  }
  async function newList(){
    const tabs=await chrome.tabs.query({url:["https://kt.shopling.co.kr/*","https://a.shopling.co.kr/*"]});
    const source=tabs.find(t=>isPath(t.url,listPath)) || tabs.find(t=>hostOK(t.url) && !/login/i.test(t.url));
    return chrome.tabs.create({url:(source?new URL(source.url).origin:"https://kt.shopling.co.kr")+listPath,active:false});
  }
  const listFn=(cmd,q,rows)=>globalThis.receiptBulkList?.(cmd,q,rows) ?? null;
  const popupFn=(cmd,mode,source,ids)=>globalThis.receiptBulkPopup?.(cmd,mode,source,ids) ?? null;
  async function execute(id,func,args,frameId=0){
    const results=await chrome.scripting.executeScript({target:{tabId:id,frameIds:[frameId]},func,args});
    if(!results.length || results[0].error)throw Error(results[0]?.error?.message || "샵플링 작업창과 연결할 수 없습니다.");
    return results[0].result;
  }
  async function search(id,q){
    for(let n=0;n<60;n++){
      const t=await tab(id);
      if(!t)throw Error("샵플링 조회창이 닫혔습니다.");
      if(t.status==="complete" && isPath(t.url,listPath) && await execute(id,listFn,["search",q,[]]))return;
      await sleep(250);
    }
    throw Error("샵플링 로그인 또는 A21 조회창을 확인하세요.");
  }
  async function scan(p){
    if(!Array.isArray(p.ids) || !p.ids.length || p.ids.length>25 || !p.ids.every(id=>/^\d{5,9}$/.test(id)))throw Error("조회할 상품번호가 잘못되었습니다.");
    const t=await newList(),q={byId:false,ids:p.ids};
    try{
      await search(t.id,q);
      for(let n=0;n<80;n++){
        if((await tab(t.id))?.status==="complete"){
          const value=await execute(t.id,listFn,["read",q,[]]).catch(()=>null);
          if(value)return value;
        }
        await sleep(250);
      }
      throw Error("A21 상품연동번호 조회가 끝나지 않았습니다.");
    }finally{if(isPath((await tab(t.id))?.url,listPath))await chrome.tabs.remove(t.id).catch(()=>{});}
  }
  // Run in the result document itself. A spinner or a partial table can never close a batch.
  function resultRows(stage){
    const clean=s=>String(s || "").replace(/\s/g,"");
    if(document.readyState!=="complete")return null;
    const active=[...document.querySelectorAll("div,span,p")].some(el=>el.childElementCount===0 &&
      /^(처리중입니다[.!]?|잠시만기다려주시기바랍니다[.!]?)$/.test(clean(el.textContent)) && el.checkVisibility({visibilityProperty:true}));
    const rows=[];
    for(const table of document.querySelectorAll("table")){
      let id=-1,outcome=-1,reason=-1,goods=-1,marketCode=-1;
      for(const tr of table.rows){
        if(tr.closest("table")!==table)continue;
        const cells=[...tr.cells].map(c=>clean(c.innerText));
        const col=cells.findIndex(t=>/^상품연동(코드|번호)$/.test(t));
        if(col>=0){id=col;goods=cells.indexOf("상품번호");marketCode=cells.indexOf("쇼핑몰상품코드");outcome=cells.indexOf("성공여부");reason=cells.findIndex(t=>/^실패(메시지|메세지|사유)$/.test(t));continue;}
        if(id<0 || outcome<0 || !/^\d+$/.test(cells[id]))continue;
        const label=cells[outcome];
        rows.push({id:cells[id],key:cells[goods],code:cells[marketCode],outcome:/성공$/.test(label)?"success":/실패$/.test(label)?"failure":"pending",
          reason:reason>=0?String(tr.cells[reason]?.innerText??"").trim().slice(0,400):""});
      }
    }
    const footer={parent:/상품상태변경전송이?완료/,options:/상품옵션(?:수정)?전송이?완료/,pricedOptions:/상품옵션(?:수정)?전송이?완료/,price:/상품수정전송이?완료/}[stage];
    return {active,rows,ended:footer.test(clean(document.body.innerText))};
  }
  async function result(s){
    const tabs=await chrome.tabs.query({});
    const keys=tabs.map(t=>childKey(s.token,t.id));
    const [records,persisted]=await Promise.all([chrome.storage.session.get([...keys,originKey(s.popup)]),chrome.storage.local.get(keys)]);
    const found=new Map(), reasons=new Map(), contributing=[], pins=[];
    let ended=false;
    for(const t of tabs){
      const k=childKey(s.token,t.id), saved=persisted[k];
      const source=records[originKey(s.popup)];
      const native=t.id===s.popup && (!s.bindingVersion || source?.token===s.token) ||
        (!s.bindingVersion && t.openerTabId===s.popup) || records[k];
      if(!resultHost(t.url) || (!native && !saved))continue;
      const frames=await chrome.webNavigation.getAllFrames({tabId:t.id}).catch(()=>[]);
      const top=frames?.find(f=>f.frameId===0);
      if(!native && !(top?.documentId && saved.documentId===top.documentId && saved.popup===s.popup && saved.frame===s.frame))continue;
      if(native && top?.documentId && saved?.documentId!==top.documentId)
        await chrome.storage.local.set({[k]:{token:s.token,popup:s.popup,frame:s.frame,documentId:top.documentId}});
      const frameIds=(frames || []).filter(f=>resultHost(f.url)).map(f=>f.frameId);
      if(!frameIds.length)continue;
      const docs=await chrome.scripting.executeScript({target:{tabId:t.id,frameIds},func:resultRows,args:[s.stage]}).catch(()=>[]);
      for(const {result:doc} of docs){
        if(doc?.active)return null;
        if(!doc?.rows?.length)continue;
        if(doc.ended)ended=true;
        pins.push(k);
        contributing.push(t.id);
        for(const row of doc.rows){
          const expected=s.rows.find(r=>r.id===row.id);
          if(!expected || (s.oneProduct && (expected.key!==row.key || (expected.code && expected.code!==row.code))) || !["success","failure"].includes(row.outcome) || (found.has(row.id)&&found.get(row.id)!==row.outcome))return null;
          found.set(row.id,row.outcome);
          if(row.outcome==="failure" && row.reason)reasons.set(row.id,row.reason);
        }
      }
    }
    if(!ended || found.size!==s.rows.length)return null;
    return {tabs:[...new Set(contributing)],pins,receipt:{token:s.token,popup:s.popup,frame:s.frame,rows:[...found].map(([id,outcome])=>({id,outcome,...(reasons.has(id)?{reason:reasons.get(id)}:{})}))}};
  }
  const waiting=new Map();
  async function step(p,init,readOnly){
    let s=await read(p.token);
    if(!s){
      if(!init)throw Error("이 브라우저에 원래 묶음의 실행 기록이 없습니다. 중복 송신을 차단했습니다.");
      const v=await canonical(p);
      if(v.serial?.batch?.token!==p.token || v.serial.owner)throw Error("대기열과 묶음이 일치하지 않습니다.");
      if((await loadState())?.state==="RUNNING")throw Error("앞선 A21 작업이 실행 중입니다.");
      s={token:p.token,ctx:{draftId:p.draftId,month:p.month,scope:p.scope,owner:p.owner},stage:v.next,rows:v.serial.batch.rows,oneProduct:v.verifiedFlow===true,silverMinimum:v.silverMinimum===true,phase:"reserved"};
      await save(s);
    }
    if(s.phase==="restore"){s.receipt.minimum=await silverMinimum.finish(s);s.phase="done";await save(s);}
    if(readOnly && !["done","result"].includes(s.phase))throw Error("원래 송신 결과를 확인할 단계가 아닙니다.");
    if(s.phase==="done")return {state:"DONE",receipt:s.receipt};
    if(init){
      if(s.ctx.owner!==p.owner)throw Error("이 묶음을 시작한 브라우저에서 이어가세요.");
      return {state:"READY"};
    }
    if(s.phase==="reserved"){
      const v=await canonical(s.ctx);
      if(v.serial?.batch?.token!==s.token || v.serial.owner!==s.ctx.owner)throw Error("활성 묶음의 송신 차례를 확인하세요.");
      s.phase="list";await save(s);
    }
    const q={byId:true,ids:s.rows.map(r=>r.id),oneProduct:s.oneProduct,requirePrices:s.oneProduct && s.stage==="price"};
    if(!q.ids.length || q.ids.length>200)throw Error("묶음은 1~200행이어야 합니다.");
    if(s.phase==="list"){
      const t=await newList();s.list=t.id;await save(s);await search(t.id,q);s.phase="searched";await save(s);
    }
    if(s.phase==="searched" && (await tab(s.list))?.status==="complete"){
      const value=await execute(s.list,listFn,["read",q,[]]);
      if(value?.rows){
        const v=await canonical(s.ctx);
        if(v.serial?.batch?.token!==s.token || v.serial.owner!==s.ctx.owner)throw Error("원래 묶음이 변경되었습니다.");
        if(!value.source)throw Error("조회 목록의 쇼핑몰별 판매가를 확인하세요.");
        s.source=value.source;s.phase="opening";await save(s);
        const opened=await execute(s.list,listFn,["open",q,s.rows]);
        if(opened?.source!==s.source)throw Error("원래 수정전송 팝업을 확인하세요.");
        s.source=opened.source;await save(s);
      }
    }
    if(s.phase==="opening"){
      const popups=(await chrome.tabs.query({})).filter(t=>t.openerTabId===s.list && isPath(t.url,popupPath));
      if(popups.length>1)throw Error("원래 송신창이 여러 개입니다. 묶음 결과를 확인하세요.");
      if(popups.length===1 && popups[0].status==="complete"){
        s.popup=popups[0].id;s.frame=0;s.phase="configure";await save(s);
      }
    }
    if(s.phase==="configure"){
      const mode={parent:"STATUS_SELLING",options:"OPTION",price:"PRICE",pricedOptions:"OPTION"}[s.stage];
      const v=await canonical(s.ctx);
      if(v.serial?.batch?.token!==s.token || v.serial.owner!==s.ctx.owner)throw Error("송신 직전 차시 대상이 변경되었습니다.");
      if(!s.source || !isPath((await tab(s.popup))?.url,popupPath))throw Error("원래 상품수정 팝업을 확인하세요.");
      const configured=await execute(s.popup,popupFn,["configure",mode,s.source,q.ids],s.frame);
      if(configured==null)return {state:"WAITING",phase:"configure"};
      if(configured!==true)throw Error("원래 송신창의 선택을 확인할 수 없습니다.");
      if(s.silverMinimum){
        if(!v.silverMinimum)throw Error("은세척천 임시수량 작업 변경");
        await silverMinimum.prepare(s);
      }
      await chrome.storage.session.set({[originKey(s.popup)]:{token:s.token,frame:s.frame}});
      s.phase="result";s.bindingVersion=2;s.resultSince=Date.now();await save(s); // Durable before the only external submit. A lost response is reconciled without replay.
      if(s.silverMinimum)await silverMinimum.beforeSubmit(s);
      await execute(s.popup,popupFn,["submit",mode,s.source,q.ids],s.frame).catch(()=>null);
    }
    if(s.phase==="result"){
      if(!s.resultSince){s.resultSince=Date.now();await save(s);}
      const completed=await result(s);
      if(completed){
        s.receipt=completed.receipt;
        if(s.silverMinimum){s.phase="restore";await save(s);s.receipt.minimum=await silverMinimum.finish(s);}
        s.phase="done";await save(s);
        for(const id of new Set([...completed.tabs,s.popup,s.list])){
          const owned=await tab(id);
          if(owned && ((id===s.list && isPath(owned.url,listPath)) ||
            (resultHost(owned.url) && (completed.tabs.includes(id) || (id===s.popup && isPath(owned.url,popupPath))))))await chrome.tabs.remove(id).catch(()=>{});
        }
        await chrome.storage.session.remove([originKey(s.popup),...completed.tabs.flatMap(id=>[childKey(s.token,id),originKey("child:"+id)])]);
        if(completed.pins.length)await chrome.storage.local.remove(completed.pins);
        return {state:"DONE",receipt:s.receipt};
      }
      if(Date.now()-s.resultSince>=reviewAfter)return {state:"RESULT_REVIEW",phase:"result",since:s.resultSince};
    }
    return {state:"WAITING",phase:s.phase};
  }
  return async (cmd,p)=>{
    if(cmd==="SERIAL_SCAN")return scan(p);
    if(!/^[a-f0-9]{64}$/.test(p.token))throw Error("원래 묶음 식별자가 없습니다.");
    if(!waiting.has(p.token))waiting.set(p.token,step(p,cmd==="SERIAL_INIT",cmd==="SERIAL_RESULT").finally(()=>waiting.delete(p.token)));
    return waiting.get(p.token);
  };
})();
