/* global chrome */
// This command has no marketplace-submit action. The only writable surface is the owned A4 form.
const supplierEditor = (() => {
  const origin = "https://kt.shopling.co.kr";
  const pause = ms => new Promise(r => setTimeout(r, ms));
  async function execute(tabId, documentId, func, args) {
    const [result] = await chrome.scripting.executeScript({target:{tabId, documentIds:[documentId]}, func, args});
    if (!result || result.documentId !== documentId || result.error) throw Error("원래 작업창을 확인할 수 없습니다.");
    return result.result;
  }

  async function clickOnce(tabId, doc, item, action) {
    let timer;
    try {
      return await Promise.race([execute(tabId,doc,nativeAction,[item,action]),
        new Promise((_,reject) => {timer=setTimeout(()=>reject(Error("원래 확인창 응답 시간 초과")),12000);})]);
    } finally { clearTimeout(timer); }
  }

  async function requestFromOps(body) {
    if (location.origin !== "https://commerce-os-ops-center.vercel.app" || location.pathname !== "/china-order-manager")
      throw Error("원래 OPS 발주차시에서 실행하세요.");
    const res = await fetch("/api/china-order-manager/receipt-universe/supplier-editor", {
      method:"POST", headers:{"content-type":"application/json"}, credentials:"same-origin",
      cache:"no-store", body:JSON.stringify(body), signal:AbortSignal.timeout(115000),
    });
    const data = await res.json();
    return res.ok ? data : {status:res.status,error:data.message || "원장 확인 필요"};
  }

  function nativeAction(item, action) {
    const u = new URL(location.href);
    if (window !== window.top || u.origin !== "https://kt.shopling.co.kr" || u.pathname !== "/prod/prodInfo.phtml" ||
        u.searchParams.get("mode") !== "modify" || u.searchParams.get("popup") !== "Y" || u.searchParams.get("prod_id") !== item.key ||
        !/^\d{5,9}$/.test(item.key) || !/^[A-Z]{3}\d+-\d+\(\d+\)$/.test(item.before) ||
        item.after !== item.before.replace("(","_").slice(0,-1)) return false;
    const rows = [...document.querySelectorAll("tr")];
    const labeled = name => rows.filter(row => row.cells[0]?.innerText.trim() === name);
    const ids = labeled("샵플링상품코드"), codes = labeled("자사상품코드");
    if (ids.length !== 1 || ids[0].cells[1]?.innerText.trim().match(/^\d+\b/)?.[0] !== item.key || codes.length !== 1) return false;
    const group = document.querySelector("#p_group1")?.selectedOptions?.[0]?.textContent.trim();
    if (!/^도매[1-4]$/.test(item.group) || ![item.group+"번","실재고 "+item.group+"번"].includes(group)) return false;
    const fields = codes[0].querySelectorAll('input[type=text][name=ptn_goods_cd]');
    const checks = [...codes[0].querySelectorAll('input[type=button]')].filter(e => e.value === "중복확인");
    const saves = [...document.querySelectorAll('input[type=button]')].filter(e => e.value === "저장" && e.getAttribute("onclick")?.replace(/\s/g,"") === "check_submit(frm);");
    const f = fields[0];
    if (fields.length !== 1 || f.disabled || f.readOnly || checks.length !== 1 || checks[0].disabled ||
        saves.length !== 1 || saves[0].disabled || !saves[0].getClientRects().length) return false;
    if (action === "check" && f.value === item.before) {
      f.value = item.after;
      f.dispatchEvent(new Event("input",{bubbles:true}));
      f.dispatchEvent(new Event("change",{bubbles:true}));
      checks[0].click();
      return true;
    }
    if (action === "save" && f.value === item.after) {
      saves[0].click();
      return true;
    }
    return false;
  }

  function classifyDialog(phase, type, raw) {
    const msg = String(raw || "").replace(/\s/g,"");
    if (phase === "check" && type === "alert" && /^사용가능한코드입니다[.!]?$/.test(msg)) return "available";
    if (phase === "save" && type === "confirm" &&
        /^(?:(?:상품(?:정보)?|입력한내용|수정한내용)(?:을|를)?)?(?:저장|수정)(?:하시겠습니까|할까요)\??$/.test(msg)) return "accept";
    if (phase === "save" && type === "alert" && /^(?:(?:상품(?:정보)?|입력한내용)(?:이|가)?)?(?:정상적으로)?(?:수정|저장)(?:되었|됐|했)습니다[.!]?$/.test(msg)) return "accept";
    return "hold";
  }

  async function run(sender, input) {
    if (!sender.documentId || sender.frameId !== 0 || !sender.tab?.id) throw Error("OPS 원래 탭 확인 필요");
    const {draftId,month,jobId,linkId,ticket} = input;
    const inspect = async action => {
      const value = await execute(sender.tab.id, sender.documentId, requestFromOps,
        [{draftId,month,jobId,linkId,ticket,action}]);
      if (action === "inspect" && value?.status === 409) return {state:"held",key:input.expectedKey,reason:value.error};
      if (!value || value.error) throw Error(value?.error || "OPS 원장을 다시 확인하세요.");
      return value;
    };
    const item = await inspect("inspect");
    if (!/^\d{5,9}$/.test(input.expectedKey) || item.key !== input.expectedKey) throw Error("원래 상품번호를 확인하세요.");
    if (item.state === "confirmed") return {state:"confirmed",key:item.key};
    if (item.state !== "ready") return {state:"held",key:item.key,reason:item.reason || "기존 저장 시도 확인 대기"};
    const url = origin + "/prod/prodInfo.phtml?mode=modify&opt_mode=modify&popup=Y&prod_id=" + item.key;
    const tab = await chrome.tabs.create({url,active:false});
    const debug = {tabId:tab.id};
    let attached = false, available = false, problem = "", phase = "check", claimed = false;
    const onDialog = (source, method, p) => {
      if (source.tabId !== tab.id || method !== "Page.javascriptDialogOpening") return;
      let own = false;
      try { const u = new URL(p.url); own = u.origin === origin && u.pathname.startsWith("/prod/"); } catch { /* unrecognized dialog */ }
      const decision = own ? classifyDialog(phase,p.type,p.message) : "hold";
      if (decision === "hold") problem = "샵플링 안내 확인 필요 · " + String(p.message || "").slice(0,120);
      void chrome.debugger.sendCommand(debug,"Page.handleJavaScriptDialog",{accept:decision !== "hold"}).then(() => {
        if (decision === "available") available = true;
      }).catch(() => { problem = "원래 샵플링 확인창 응답을 읽지 못했습니다."; });
    };
    try {
      const deadline = Date.now() + 22000;
      let doc;
      do {
        const t = await chrome.tabs.get(tab.id);
        if (t.status === "complete" && t.url === url) {
          const f = await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0});
          if (f?.url === url && f.documentId) { doc = f.documentId; break; }
        }
        await pause(200);
      } while (Date.now() < deadline);
      if (!doc) throw Error("샵플링 상품수정 창 또는 로그인을 확인하세요.");
      await chrome.debugger.attach(debug,"1.3");
      attached = true;
      chrome.debugger.onEvent.addListener(onDialog);
      await chrome.debugger.sendCommand(debug,"Page.enable");
      if (!await clickOnce(tab.id,doc,item,"check")) throw Error("상품번호·기존 자사코드·중복확인 버튼 불일치");
      const waitUntil = Date.now() + 10000;
      while (!available && !problem && Date.now()<waitUntil) await pause(100);
      if (!available || problem) throw Error(problem || "샵플링 중복확인 결과 미수신");
      const permit = await inspect("claim");
      if (permit.state === "confirmed") return {state:"confirmed",key:item.key};
      if (permit.state !== "permitted" || ["key","before","after","group"].some(k => item[k] !== permit[k])) throw Error("기존 저장 시도 또는 수정 대상 변경");
      claimed = true;
      phase = "save";
      // The native handler can close its tab before executeScript returns.
      await clickOnce(tab.id,doc,item,"save").catch(() => false);
      for (let i=0; i<7; i++) {
        await pause(i === 0 ? 400 : 1300);
        const current = await inspect("inspect");
        if (current.state === "confirmed") return {state:"confirmed",key:item.key};
        if (problem) break;
      }
      throw Error(problem || "저장 요청 후 원장 반영 확인 대기");
    } catch (error) {
      return {state:"held",key:item.key,reason:(claimed ? "저장 시도 기록 있음 · " : "") + String(error?.message || error).slice(0,170)};
    } finally {
      if (attached) {
        chrome.debugger.onEvent.removeListener(onDialog);
        await chrome.debugger.detach(debug).catch(()=>{});
      }
      const owned = await chrome.tabs.get(tab.id).catch(()=>null);
      if (owned?.url === url) await chrome.tabs.remove(tab.id).catch(()=>{});
    }
  }
  return {run,nativeAction,classifyDialog};
})();
