// Only a locally cloned A18 root can own a cleanup ticket. Server-recovered
// assignments identify work, but do not prove Chrome tab ownership.
const seoCleanupRoot = (run, key) => "seo-owned-root:" + run + ":" + key;
const seoCleanupPrefix = "seo-finished-root:";
const seoCleanupAlarm = "seo-close-finished";
let seoSweepRunning = false;

function seoTabRole(tab) {
  if (!tab || tab.pendingUrl) return "";
  try {
    const u = new URL(tab.url);
    if (u.protocol !== "https:" || !/(^|\.)(shopling|cassnet)\.co\.kr$/i.test(u.hostname)) return "";
    if (isShoplingResultUrl(u.href)) return "result";
    if (/^\/prodlinkage\/goods_mallReg_(?:idChoice|preProdChoice)\.phtml$/i.test(u.pathname)) return "form";
    if (isAdminControlUrl(u.href)) return "admin";
  } catch {}
  return "";
}

function seoDocumentSettled() {
  if (document.readyState !== "complete") return false;
  const text = (document.body?.innerText || "").normalize("NFKC");
  if (/처리중입니다|잠시만\s*기다려주시기/.test(text)) return false;
  if (/상품\s*등록\s*전송이\s*완료되었습니다/.test(text)) return true;
  if (!/\/prod\/rgst\/[^/]+_rgst\.phtml$/i.test(location.pathname))
    return document.querySelector("iframe,frame") ? null : false;
  const count = re => Number(text.match(re)?.[1]?.replaceAll(",", "") ?? NaN);
  const total = count(/총건수\s*[:：]\s*([\d,]+)/);
  return total > 0 && count(/성공건수\s*[:：]\s*([\d,]+)/) + count(/실패건수\s*[:：]\s*([\d,]+)/) === total;
}

async function sweepSeoWindows() {
  if (seoSweepRunning) return;
  seoSweepRunning = true;
  try {
    const records = await chrome.storage.session.get(null);
    for (const [key,t] of Object.entries(records)) {
      if (!key.startsWith(seoCleanupPrefix)) continue;
      try {
        const tabs = await chrome.tabs.query({});
        const root = tabs.find(tab => tab.id === t.root);
        if (!root) { await chrome.storage.session.remove([key,t.rootKey]); continue; }
        if (root.windowId !== t.window || root.id === t.control || root.windowId === t.controlWindow) continue;
        const liveMeta = await getWorkerMeta();
        if (assignmentArray(liveMeta).some(a => a.status === "active" && a.rootTabId === t.root &&
            (liveMeta.runId !== t.run || a.goodsKey !== t.goodsKey))) continue;
        const tree = [root];
        for (let i = 0; i < tree.length; i++) {
          for (const child of tabs.filter(tab => tab.openerTabId === tree[i].id && !tree.includes(tab))) tree.push(child);
        }
        const allowed = tree.every(tab => tab.id !== liveMeta?.controlTabId && tab.windowId !== liveMeta?.controlWindowId && tab.id !== t.control && tab.windowId !== t.controlWindow &&
          (tab === root || t.tabIds.includes(tab.id)) && !tab.pendingUrl && tab.status === "complete" && (tab === root && tab.url === t.rootUrl ||
           ["form", "result"].includes(seoTabRole(tab))));
        if (!allowed) continue;
        if (t.requiresResult && !tree.some(tab => seoTabRole(tab) === "result")) continue;
        let finished = true;
        for (const tab of tree.filter(tab => seoTabRole(tab) === "result")) {
          const frames = await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},func:seoDocumentSettled});
          if (!frames.some(row => row.result === true) || frames.some(row => row.result === false)) finished = false;
        }
        if (!finished) continue;
        for (const tab of tree.reverse()) {
          const fresh = await chrome.tabs.get(tab.id).catch(() => null);
          if (!fresh) continue;
          if (fresh.windowId !== tab.windowId || fresh.url !== tab.url || fresh.pendingUrl ||
              (await chrome.tabs.query({})).some(child => child.openerTabId === tab.id)) break;
          await chrome.tabs.remove(tab.id);
        }
        if (!await chrome.tabs.get(t.root).catch(() => null)) await chrome.storage.session.remove([key,t.rootKey]);
      } catch { /* A loading or detached window will be checked again. */ }
    }
  } finally { seoSweepRunning = false; }
}

async function scheduleSeoCleanup(meta, assignment, requiresResult = true) {
  const rootKey = seoCleanupRoot(meta.runId, assignment.goodsKey);
  const root = (await chrome.storage.session.get(rootKey))[rootKey];
  if (!root || root.root !== assignment.rootTabId || root.window !== assignment.rootWindowId || assignment.serverRecovered) return;
  const key = seoCleanupPrefix + root.root;
  const previous = (await chrome.storage.session.get(key))[key];
  const same = previous?.rootKey === rootKey ? previous : null;
  await chrome.storage.session.set({ [key]: {
    ...root, rootKey, requiresResult: requiresResult || same?.requiresResult === true,
    tabIds: [...new Set([...(same?.tabIds || []), ...(assignment.tabIds || [])])], run: meta.runId, goodsKey: assignment.goodsKey, control: meta.controlTabId, controlWindow: meta.controlWindowId,
  } });
  await chrome.alarms.create(seoCleanupAlarm, { periodInMinutes: 1 });
  void sweepSeoWindows().catch(() => {});
}
chrome.alarms.onAlarm.addListener(a => { if (a.name === seoCleanupAlarm) void sweepSeoWindows().catch(() => {}); });
