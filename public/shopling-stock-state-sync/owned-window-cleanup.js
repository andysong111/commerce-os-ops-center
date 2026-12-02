// A submit receipt can precede the final page. Cleanup owns no part of dispatch.
const stockWindowCleanup = (() => {
  const prefix = "shopling:accepted-window:";
  const alarm = "shopling:accepted-window-cleanup";
  const listPath = "/prodlinkage/goods_prod_join_list.phtml";
  const popupPath = "/prodlinkage/goods_mallmdfy_trsmt.phtml";
  const resultPath = "/prod_a/prod_status_trsmt.phtml";
  const id = value => Number.isSafeInteger(value) && value > 0;
  let sweeping = false;

  function pathOf(tab) {
    if (!tab || tab.pendingUrl) return "";
    if (tab.url === "about:blank") return "blank";
    try {
      const url = new URL(tab.url);
      return url.protocol === "https:" && /(^|\.)shopling\.co\.kr$/i.test(url.hostname)
        ? url.pathname.toLowerCase() : "";
    } catch { return ""; }
  }

  function finishedDocument(expected, expectedKeys) {
    if (document.readyState !== "complete") return "loading";
    const text = (document.body?.innerText || "").normalize("NFKC");
    if (/처리중입니다|잠시만\s*기다려주시기/.test(text)) return "loading";
    if (expectedKeys) {
      const keys = new Set();
      for (const table of document.querySelectorAll("table")) {
        let column = -1;
        for (const row of table.rows) {
          const cells = Array.from(row.cells, cell => cell.textContent.trim());
          const header = cells.indexOf("상품번호");
          if (header >= 0) column = header;
          else if (column >= 0 && /^\d+$/.test(cells[column] || "")) keys.add(cells[column]);
        }
      }
      if (!keys.size || !expectedKeys.length || [...keys].some(key => !expectedKeys.includes(key))) return false;
    }
    if (/상품\s*(?:상태\s*변경|옵션\s*(?:수정)?|수정)\s*전송이\s*완료되었습니다|(?:옵션|상품판매상태)\s*송신이\s*완료되었습니다/.test(text)) return true;
    if (!Number.isSafeInteger(expected) || expected < 1 || !/전송\s*결과입니다/.test(text) ||
        /처리중입니다|잠시만\s*기다려주시기/.test(text)) return false;
    const counts = re => Array.from(text.matchAll(re), m => Number(m[1].replaceAll(",", "")));
    const totals = counts(/총건수\s*[:：]\s*([\d,]+)/g);
    const ok = counts(/성공건수\s*[:：]\s*([\d,]+)/g);
    const failed = counts(/실패건수\s*[:：]\s*([\d,]+)/g);
    return totals.length > 0 && totals.length === ok.length && totals.length === failed.length &&
      totals.every((n, i) => n === ok[i] + failed[i]) && totals.reduce((a,b) => a+b, 0) === expected;
  }

  async function record(active, entry, workerDone) {
    const proof = entry?.evidence?.originalSubmitReceipt;
    const popup = entry?.acceptedPopupTabId;
    const worker = active?.a21ExecutionWorkerHf76;
    const job = active?.job;
    if (!job?.jobId || !id(popup) || proof?.popupTabId !== popup ||
        !proof.shoplingSubmitInvoked || !proof.submitConfirmSeen || !proof.receiptKey ||
        !id(worker?.tabId) || worker.tabId === popup ||
        worker.ownerKey !== job.jobId + ":" + (job.executionId || job.jobId) ||
        worker.ownershipPolicy !== "HF76_PREPARED_ACK_FRESH_A21_WORKER") return;
    const result = entry.evidence.exactOwnerResultTabId;
    const ticket = { popup, result, keys: String(proof.goodsKeyQuery || "").split(",").filter(Boolean), list: worker.tabId, window: worker.windowId, expected: proof.payloadCount };
    const records = { [prefix + "popup:" + popup]: ticket };
    if (workerDone) records[prefix + "list:" + worker.tabId] = { list: worker.tabId, window: worker.windowId };
    await chrome.storage.session.set(records);
    await chrome.alarms.create(alarm, { periodInMinutes: 1 });
    void sweep().catch(() => {});
  }

  async function protectedTab(tabId) {
    const stateKey = "commerceOsShoplingStockStateSyncV013";
    const active = (await chrome.storage.local.get(stateKey))[stateKey];
    if (!active) return false;
    return active.workTabs?.A21_POPUP?.tabId === tabId || active.workTabs?.A21_LIST?.tabId === tabId ||
      active.shoplingDispatchResultTabId === tabId || active.singlePopupTabId === tabId;
  }

  async function remove(tab, paths) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current) return true;
    if (current.windowId !== tab.windowId || current.url !== tab.url || !paths.includes(pathOf(current)) ||
        await protectedTab(tab.id)) return false;
    await chrome.tabs.remove(tab.id);
    return true;
  }

  async function cleanPopup(key, t, tabs) {
    const popup = tabs.find(tab => tab.id === t.popup);
    const children = tabs.filter(tab => tab.openerTabId === t.popup);
    const candidates = children.filter(tab => (pathOf(tab) === resultPath || (pathOf(tab) === "blank" && tab.id === t.result)) &&
      (!id(t.result) || t.result === t.popup || t.result === tab.id));
    if (children.length !== candidates.length || candidates.length > 1) return false;
    if (id(t.result) && t.result !== t.popup && tabs.some(tab => tab.id === t.result) && candidates[0]?.id !== t.result) return false;
    const result = candidates[0] || popup;
    if (!result) return !tabs.some(tab => tab.id === t.result);
    if (popup && ![popupPath, resultPath, "blank"].includes(pathOf(popup))) return false;
    if (popup && id(popup.openerTabId) && popup.openerTabId !== t.list) return false;
    if (await protectedTab(t.popup)) return false;
    if (!t.settled || result.id !== t.popup) {
      if (![popupPath, resultPath, "blank"].includes(pathOf(result))) return false;
      const frames = await chrome.scripting.executeScript({ target: { tabId: result.id, allFrames: true },
        func: finishedDocument, args: [t.expected ?? null, result.id !== t.popup && result.id !== t.result ? t.keys : null] });
      if (!frames.some(row => row.result === true) || frames.some(row => row.result === "loading")) return false;
      if (result.id !== t.popup) {
        if (!await remove(result, [resultPath, "blank"])) return false;
        await chrome.storage.session.set({ [key]: { ...t, settled: true } });
      }
    }
    return !popup || await remove(popup, [popupPath, resultPath, "blank"]);
  }

  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      const all = await chrome.storage.session.get(null);
      const entries = Object.entries(all).filter(([key]) => key.startsWith(prefix));
      if (!entries.length) return;
      const tabs = await chrome.tabs.query({});
      for (const [key,t] of entries) {
        try {
          if (t.popup) {
            if (!await cleanPopup(key, t, tabs)) continue;
          } else {
            const list = tabs.find(tab => tab.id === t.list);
            if (list) {
              if (entries.some(([,p]) => p.popup && p.list === t.list) || tabs.some(tab => tab.openerTabId === t.list) ||
                  list.windowId !== t.window || !await remove(list, [listPath])) continue;
            }
          }
          await chrome.storage.session.remove(key);
        } catch { /* Retry this exact receipt on the next alarm. */ }
      }
    } finally { sweeping = false; }
  }

  chrome.alarms.onAlarm.addListener(a => { if (a.name === alarm) void sweep().catch(() => {}); });
  return { record, sweep };
})();
