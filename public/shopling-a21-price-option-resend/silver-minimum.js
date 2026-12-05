/* global chrome */
// A15 owns the shared minimum. Keep the local restore obligation across OPS/worker restarts.
const silverMinimum = (() => {
  const home = "https://kt.shopling.co.kr";
  const register = "silver-minimum-11344-v1";
  const alarm = "restore-" + register;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const read = async () => (await chrome.storage.local.get(register))[register];
  const write = journal => chrome.storage.local.set({[register]:journal});
  async function until(fn, message) {
    const end = Date.now() + 16000;
    do { const result = await fn(); if (result) return result; await wait(240); } while (Date.now() < end);
    throw Error(message);
  }
  async function page(id, fn, ...args) {
    return (await chrome.scripting.executeScript({target:{tabId:id},func:fn,args}))[0]?.result;
  }
  async function visible(id, fn) {
    return until(() => page(id,fn).catch(() => null),"샵플링 기본설정 창에서 로그인·화면을 확인하세요.");
  }
  function quantity(action, expected, next) {
    if (location.origin !== "https://kt.shopling.co.kr" ||
        location.pathname !== "/preProd/SMALL_00069/pInfo_SMALL_00069.php" ||
        !Array.from(document.querySelectorAll("h2")).some(h => h.innerText.replace(/\s/g,"") === "도매꾹쇼핑몰기본정보[수정]") ||
        !Array.from(document.querySelectorAll("h1")).some(h => h.innerText.replace(/\s/g,"") === "관리정보[11344]")) return null;
    const fields = [...document.querySelectorAll('input[name="f_6"]')];
    const field = fields[0];
    if (fields.length !== 1 || !field.closest("tr")?.cells[0]?.innerText.includes("최소판매수량") ||
        field.disabled || field.readOnly || !/^\d+$/.test(field.value)) return null;
    const current = Number(field.value);
    if (action !== "save") return {current};
    if (current !== expected || !((expected === 50 && next === 63) || (expected === 63 && next === 50))) throw Error("최소판매수량이 변경되었습니다.");
    const buttons = [...document.querySelectorAll('input[type=button],button')].filter(b =>
      (b.value || b.textContent).replace(/\s/g,"") === "저장" && !b.disabled);
    if (buttons.length !== 1) throw Error("기본정보 저장 버튼 확인 필요");
    field.value = String(next);
    field.dispatchEvent(new Event("change",{bubbles:true}));
    // Let the native save dialog/close run after the extension has received acknowledgement.
    setTimeout(() => buttons[0].click(), 0);
    return {current, requested:next};
  }
  function searchList() {
    const all = document.querySelector("#all_srch_no_term_btn");
    const mall = document.querySelector("#bw_mall_cd");
    const search = [...document.querySelectorAll("input[type=button],button")].filter(b => (b.value || b.innerText).trim() === "검색");
    if (!all || !mall || search.length !== 1 || ![...mall.options].some(o => o.value==="SMALL_00069" && o.text.trim()==="도매꾹")) return false;
    if (!all.checked) all.click();
    mall.value = "SMALL_00069";
    mall.dispatchEvent(new Event("change",{bubbles:true}));
    search[0].click();
    return true;
  }
  function openEdit(click) {
    const trs = [...document.querySelectorAll("tr")].filter(tr =>
      [...tr.cells].some(c => c.innerText.trim() === "11344") &&
      [...tr.cells].some(c => c.innerText.replace(/\s/g,"") === "도매꾹everysale999"));
    if (trs.length !== 1) return false;
    const edits = [...trs[0].querySelectorAll("input[type=button]")].filter(b => b.value === "수정");
    if (edits.length !== 1) return false;
    if (click) edits[0].click();
    return true;
  }
  async function withEditor(fn) {
    const list = await chrome.tabs.create({url:home+"/prejoin_new/list_basic.phtml",active:false});
    let editor;
    try {
      await visible(list.id, () => !!document.querySelector("#bw_mall_cd"));
      if (!await page(list.id,searchList)) throw Error("A15 도매꾹 검색 조건 확인 필요");
      await until(() => page(list.id,openEdit,false).catch(() => false),"11344 everysale999 수정 화면 확인 필요");
      await page(list.id,openEdit,true).catch(()=>null);
      editor = await until(async () => {
        const opened = (await chrome.tabs.query({})).filter(t => t.openerTabId === list.id &&
          t.url?.split("?")[0] === home+"/preProd/SMALL_00069/pInfo_SMALL_00069.php");
        if (opened.length > 1) throw Error("A15 원래 수정창 확인 필요");
        return opened[0];
      },"A15 원래 기본정보 수정창 확인 필요");
      const value = await until(() => page(editor.id,quantity,"read").catch(()=>null),"A15 최소판매수량을 읽을 수 없습니다.");
      return await fn(editor.id,value.current);
    } finally {
      if (editor) await chrome.tabs.remove(editor.id).catch(()=>{});
      await chrome.tabs.remove(list.id).catch(()=>{});
    }
  }
  async function getQuantity() { return withEditor(async (_,value) => value); }
  async function saveAndObserve(id, from, to) {
    // Shopling can show a native confirmation before POST and an alert on its response.
    // Watch only the popup newly opened by this operation and the expected save dialog.
    const target = {tabId:id};
    const handleDialog = (source, method, params) => {
      if (source.tabId !== id || method !== "Page.javascriptDialogOpening") return;
      if (params.url?.split("?")[0] !== home+"/preProd/SMALL_00069/pInfo_SMALL_00069.php" &&
          !(params.type === "alert" && params.url?.startsWith(home+"/preProd/SMALL_00069/"))) return;
      const message = String(params.message || "").replace(/\s/g,"");
      const confirmSave = params.type === "confirm" &&
        /^(?:(?:쇼핑몰)?기본(?:설정|정보)(?:를|을)?|(?:입력|수정)한(?:내용|정보)(?:을|를)?)?(?:수정|저장)(?:하시겠습니까|할까요)\??$/.test(message);
      // An alert has no affirmative branch. A successful independent readback is still mandatory.
      if (params.type === "alert" || confirmSave)
        void chrome.debugger.sendCommand(target,"Page.handleJavaScriptDialog",{accept:true}).catch(()=>{});
    };
    await chrome.debugger.attach(target,"1.3");
    chrome.debugger.onEvent.addListener(handleDialog);
    try {
      await chrome.debugger.sendCommand(target,"Page.enable");
      const request = await page(id,quantity,"save",from,to);
      if (request?.requested !== to) throw Error("기본정보 저장 대상 확인 필요");
      await until(async () => !(await chrome.tabs.get(id).catch(()=>null)), "샵플링 기본정보 저장 결과 확인 필요")
        .catch(()=>null); // Some Shopling responses leave the editor open. Reopen A15 and verify the value.
    } finally {
      chrome.debugger.onEvent.removeListener(handleDialog);
      await chrome.debugger.detach(target).catch(()=>{});
    }
  }
  async function change(from,to) {
    await withEditor(async (id,current) => {
      if (current === to) return;
      if (current !== from) throw Error("다른 작업에서 최소판매수량이 변경되었습니다.");
      await saveAndObserve(id,from,to);
    });
    if (await getQuantity() !== to) throw Error("샵플링 기본정보 저장 후 재조회 불일치");
  }
  async function verifyMapping() {
    const t = await chrome.tabs.create({url:home+"/prodlinkage/goods_prod_mapping_rgst.phtml?mode=modify_info&idx=3346725",active:false});
    try {
      await visible(t.id, () => {
        const text = document.body?.innerText.replace(/\s/g,"") || "";
        const match = document.querySelector('input[name=pre_item_head1_idx]');
        return location.origin==="https://kt.shopling.co.kr" && match?.value==="11344" &&
          [...document.querySelectorAll("tr")].some(r=>r.cells.length===2 && r.cells[0].innerText.includes("샵플링상품코드") && r.cells[1].innerText.trim()==="116552") &&
          [...document.querySelectorAll("tr")].some(r=>r.cells.length===2 && r.cells[0].innerText.includes("쇼핑몰상품코드") && r.cells[1].innerText.trim()==="47924506") &&
          [...document.querySelectorAll("select")].some(s=>s.selectedOptions[0]?.text.trim()==="everysale999") && text.includes("도매꾹");
      });
    } finally { await chrome.tabs.remove(t.id).catch(()=>{}); }
  }
  function matches(s) {
    const r = s.rows?.[0];
    return s.stage === "price" && s.rows.length === 1 && r.id==="3346725" && r.key==="116552" &&
      r.mall==="SMALL_00069" && r.account==="everysale999" && r.code==="47924506" && r.expectedPrice===80;
  }
  const locked = fn => navigator.locks.request(register,fn);
  async function restore(j) {
    if (j.phase==="restored") return;
    await change(63,50);
    await write({...j,phase:"restored"});
    await chrome.alarms.clear(alarm);
  }
  void read().then(async j => {
    if (j && j.phase !== "restored" && !(await chrome.alarms.get(alarm)))
      await chrome.alarms.create(alarm,{delayInMinutes:1,periodInMinutes:1});
  }).catch(()=>{});
  chrome.alarms.onAlarm.addListener(a => {
    if (a.name !== alarm) return;
    void read().then(async j => {
      if (!j || j.phase === "restored") return;
      if (j.phase === "submitted") {
        try { await receiptSerial("SERIAL_RESULT",{token:j.token}); } finally {
          // If a result popup is lost, restore only the shared template after the grace period.
          // The item remains unconfirmed and the original submit is never repeated.
          if (Date.now() >= j.restoreBy) await locked(async () => {
            const latest = await read();
            if (latest?.token === j.token && latest.phase === "submitted") await restore(latest);
          });
        }
      } else if (Date.now() >= j.deadline) await locked(async () => {
        const latest = await read();
        if (latest?.token === j.token && ["raising","ready"].includes(latest.phase)) await restore(latest);
      });
    }).catch(()=>{});
  });
  return {
    matches,
    async prepare(s) {
      if (!matches(s)) throw Error("은세척천 전용 대상 불일치");
      return locked(async () => {
        let j = await read();
        if (j && j.token !== s.token && j.phase !== "restored") throw Error("앞선 기본수량 복원 대기");
        if (j?.token === s.token && j.phase === "submitted") throw Error("기존 은세척천 송신 결과 확인 중");
        if (j?.token === s.token && (j.phase==="restored" || Date.now() >= j.deadline))
          throw Error("은세척천 임시 설정 사용 기한 종료 · 원래 송신 결과 확인 필요");
        await verifyMapping();
        if (j?.token !== s.token) {
          if (await getQuantity() !== 50) throw Error("기본설정 원래 최소판매수량 50개 확인 필요");
          j={token:s.token,phase:"raising",deadline:Date.now()+120000};
          await chrome.alarms.create(alarm,{delayInMinutes:1,periodInMinutes:1});
          await write(j);
          await change(50,63);
        } else if (await getQuantity() !== 63) throw Error("기존 최소수량 변경 시도 확인 필요");
        if (Date.now() >= j.deadline-10000) throw Error("임시 최소수량 사용 기한 확인 필요");
        await write({...j,phase:"ready"});
      });
    },
    async beforeSubmit(s) {
      await locked(async () => {
        const j=await read();
        if (!j || j.token!==s.token || j.phase!=="ready" || Date.now()>=j.deadline)
          throw Error("원래 최소판매수량 설정 확인 필요");
        await write({...j,phase:"submitted",restoreBy:Date.now()+10*60*1000});
      });
    },
    async finish(s) {
      return locked(async () => {
        const j=await read();
        if (!matches(s) || !j || j.token!==s.token) throw Error("원래 임시수량 이력 확인 필요");
        await restore(j);
        return {template:"11344",original:50,sent:63,restored:50};
      });
    },
  };
})();
