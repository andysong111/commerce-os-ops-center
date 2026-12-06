/* global chrome, domeForms, supplierEditor */
const domeLocal = (() => {
  const host = "https://kt.shopling.co.kr";
  const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
  async function frame(tabId,url,previous) {
    const until = Date.now() + 18000;
    do {
      const t = await chrome.tabs.get(tabId);
      if (t.status === "complete" && t.url === url) {
        const f = await chrome.webNavigation.getFrame({tabId,frameId:0});
        if (f?.url === url && f.documentId && f.documentId !== previous) return f.documentId;
      }
      await wait(180);
    } while (Date.now() < until);
    throw Error("샵플링 원래 작업창 또는 로그인 확인 필요");
  }
  async function call(tabId,documentId,func,args) {
    const [r] = await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},func,args});
    if (r?.documentId !== documentId || r.error) throw Error("원래 문서 응답 확인 필요");
    return r.result;
  }
  async function ops(body) {
    if (location.origin !== "https://commerce-os-ops-center.vercel.app" || location.pathname !== "/china-order-manager") throw Error("원래 OPS 발주차시 확인 필요");
    const response = await fetch("/api/china-order-manager/receipt-universe/dome-split/local",{
      method:"POST",cache:"no-store",credentials:"same-origin",headers:{"content-type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.timeout(65000)});
    const result = await response.json();
    if (!response.ok) throw Error(result.message || "분리 원장 확인 실패");
    return result;
  }
  async function owned(url,task) {
    const tab = await chrome.tabs.create({url,active:false});
    try { return await task(tab.id,await frame(tab.id,url)); }
    finally {
      const now = await chrome.tabs.get(tab.id).catch(()=>null);
      if (now?.url && new URL(now.url).origin === host &&
          [new URL(url).pathname,"/prodlinkage/goods_prod_mapping_bulk_action.phtml"].includes(new URL(now.url).pathname))
        await chrome.tabs.remove(tab.id).catch(()=>{});
    }
  }
  function dialogDecision(phase,type,msg) {
    if (phase === "check") return supplierEditor.classifyDialog("check",type,msg);
    if (phase === "save" || phase === "upload") {
      const decision = supplierEditor.classifyDialog("save",type,msg);
      if (decision !== "hold") return decision;
      const v = String(msg).replace(/\s/g,"");
      if (type === "confirm" && /^(?:(?:상품|연동상품|엑셀파일|파일)(?:을|를)?)?(?:복사|등록|업로드)(?:하시겠습니까|할까요)\??$/.test(v)) return "accept";
      if (type === "alert" && /^(?:정상적으로)?(?:등록|업로드|복사)(?:되었|됐)습니다[.!]?$/.test(v)) return "accept";
    }
    return "hold";
  }
  async function withDialogs(id,url,task) {
    const debug = {tabId:id}, status = {phase:"",available:false,problem:""};
    const onEvent = (source,method,p) => {
      if (source.tabId !== id || method !== "Page.javascriptDialogOpening") return;
      const where = new URL(p.url);
      const ours = where.origin === host && (where.pathname === new URL(url).pathname ||
        (status.phase === "upload" && where.pathname === "/prodlinkage/goods_prod_mapping_bulk_action.phtml"));
      const decision = ours ? dialogDecision(status.phase,p.type,p.message) : "hold";
      if (decision === "hold") status.problem = "샵플링 안내 · " + String(p.message).slice(0,140);
      void chrome.debugger.sendCommand(debug,"Page.handleJavaScriptDialog",{accept:decision !== "hold"}).then(()=>{
        if (decision === "available") status.available = true;
      }).catch(()=>{status.problem="샵플링 확인창 응답 미확인";});
    };
    await chrome.debugger.attach(debug,"1.3");
    chrome.debugger.onEvent.addListener(onEvent);
    try {
      await chrome.debugger.sendCommand(debug,"Page.enable");
      return await task(status);
    } finally {
      chrome.debugger.onEvent.removeListener(onEvent);
      await chrome.debugger.detach(debug).catch(()=>{});
    }
  }

  // Consume the single native download in the owned A25 tab. The selected reason is submitted normally.
  async function exportBytes(id,trigger) {
    const debug={tabId:id}, cmd=(method,params={})=>chrome.debugger.sendCommand(debug,method,params);
    let resolve,reject,timer,captured=false;
    const result=new Promise((yes,no)=>{resolve=yes;reject=no;});
    const event=(source,method,p)=>{
      if(source.tabId!==id || method!=="Fetch.requestPaused")return;
      const requestId=p.requestId, url=new URL(p.request.url);
      const headers=(p.responseHeaders || []).map(h=>h.name.toLowerCase()+":"+h.value).join("\n");
      if(captured || url.origin!==host || p.responseStatusCode!==200 ||
         !/content-disposition:.*attachment|content-type:.*(?:excel|spreadsheet|octet-stream)/i.test(headers)) {
        void cmd("Fetch.continueRequest",{requestId}).catch(()=>{});return;
      }
      captured=true;
      void (async()=>{
        const {stream}=await cmd("Fetch.takeResponseBodyAsStream",{requestId});
        let data="";
        try {
          for (;;) {
            const r=await cmd("IO.read",{handle:stream,size:65536});
            data+=r.base64Encoded ? atob(r.data) : r.data;
            if(data.length>4000000)throw Error("선택 연동표 용량 초과");
            if(r.eof)break;
          }
        } finally {await cmd("IO.close",{handle:stream}).catch(()=>{});}
        await cmd("Fetch.fulfillRequest",{requestId,responseCode:200,responseHeaders:[{name:"Content-Type",value:"text/plain"}],body:btoa("OK")});
        if(!data.startsWith("PK"))throw Error("샵플링 A25 엑셀 형식 확인 필요");
        return btoa(data);
      })().then(resolve,reject);
    };
    await chrome.debugger.attach(debug,"1.3");
    chrome.debugger.onEvent.addListener(event);
    try {
      await cmd("Fetch.enable",{patterns:[{urlPattern:host+"/*",requestStage:"Response"}]});
      timer=setTimeout(()=>reject(Error("선택한 연동표 원본 다운로드 확인 필요")),18000);
      const pair=await Promise.all([result,trigger()]);
      return pair[0];
    } finally {
      clearTimeout(timer);
      chrome.debugger.onEvent.removeListener(event);
      await cmd("Fetch.disable").catch(()=>{});
      await chrome.debugger.detach(debug).catch(()=>{});
    }
  }
  async function run(sender, input) {
    if (!sender.documentId || sender.frameId !== 0 || !sender.tab?.id) throw Error("원래 OPS 탭 확인 필요");
    const {draftId,month,linkId,expectedKey,ticket}=input;
    const query=(action,extra={})=>call(sender.tab.id,sender.documentId,ops,[{draftId,month,linkId,expectedKey,ticket,action,...extra}]);
    const inspect=async()=>{
      const v=await query("inspect");
      if (v?.link?.id!==linkId || v.link.key!==expectedKey || v.link.mall!=="SMALL_00069")throw Error("도매꾹 원래 연동 확인 필요");
      return v;
    };
    const claim=async item=>{
      const p=await query("claim",{phase:item.state,clone:item.clone,cloneCode:item.cloneCode});
      if (!p?.permitted || p.state!==item.state || p.clone!==item.clone || p.cloneCode!==item.cloneCode || p.link.id!==linkId)
        throw Error("기존 저장 또는 변경된 원장 재확인 필요");
    };
    const reconcile=async(item,issue)=>{
      for(let n=0;n<5;n++) {
        await wait(n?1200:350);
        const r=await inspect();
        if ((item.state==="copy" && ["map","ready"].includes(r.state)) || r.state==="ready")return r;
        if (issue())throw Error(issue());
      }
      throw Error("저장 시도 기록 있음 · 원장 반영 재확인 대기");
    };
    const productUrl=mode=>host+"/prod/prodInfo.phtml?mode="+mode+"&opt_mode=modify&popup=Y&prod_id="+expectedKey;
    try {
      let item=await inspect();
      if (item.pending) throw Error("이전 저장 결과 확인 대기");
      if (item.state==="copy") {
        const source=await owned(productUrl("modify"),(id,doc)=>call(id,doc,domeForms.product,[item,"source",null]));
        if (!source)throw Error("원본 상품번호·그룹 확인 필요");
        item=await owned(productUrl("copy"),(id,doc)=>withDialogs(id,productUrl("copy"),async status=>{
          status.phase="check";
          if (!await call(id,doc,domeForms.product,[item,"check",source]))throw Error("원상품·복사 그룹·중복확인 항목 확인 필요");
          const until=Date.now()+8000;
          while(!status.available && !status.problem && Date.now()<until)await wait(100);
          if(!status.available || status.problem)throw Error(status.problem || "자사상품코드 중복확인 응답 미수신");
          if(!await call(id,doc,domeForms.product,[item,"verify",source])) throw Error("복사 저장 직전 코드·그룹 확인 필요");
          await claim(item);status.phase="save";
          await call(id,doc,domeForms.product,[item,"save",source]).catch(()=>false);
          return reconcile(item,()=>status.problem);
        }));
      }
      if(item.state==="map") {
        if(item.pending)throw Error("이전 연결 결과 확인 대기");
        const list=host+"/prodlinkage/goods_prod_mapping_list.phtml";
        const bytes=await owned(list,async(id,doc)=>{
          await call(id,doc,domeForms.mapping,[item,"search",""]).catch(()=>false);
          const next=await frame(id,list,doc);
          if(!await call(id,next,domeForms.mapping,[item,"export",""]))throw Error("조회된 계정·원본·상품번호 또는 선택 범위 불일치");
          return exportBytes(id,async()=>{
            if(!await call(id,next,domeForms.mapping,[item,"download",""]))throw Error("연동상품관리 다운로드 항목 확인 필요");
          });
        });
        const upload=host+"/prodlinkage/goods_prod_mapping_upload.phtml?mode=bulk_info";
        item=await owned(upload,async(id,doc)=>{
          await chrome.scripting.executeScript({target:{tabId:id,documentIds:[doc]},files:["dome-workbook.js"]});
          if(!await call(id,doc,domeForms.mapping,[item,"file",bytes]))throw Error("도매꾹 연결 한 행의 수정용 엑셀 확인 필요");
          return withDialogs(id,upload,async status=>{
            await claim(item);status.phase="upload";
            await call(id,doc,domeForms.mapping,[item,"upload",""]).catch(()=>false);
            return reconcile(item,()=>status.problem);
          });
        });
      }
      return {key:expectedKey,state:item.state,clone:item.clone};
    } catch(e) {
      return {key:expectedKey,state:"held",reason:String(e?.message || e).slice(0,180)};
    }
  }
  return {run,dialogDecision};
})();
