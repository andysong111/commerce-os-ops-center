function insertBefore(source: string, marker: string, addition: string) {
  if (source.split(marker).length !== 2) throw new Error("HF105_WORKER_CHECKPOINT_MISMATCH");
  return source.replace(marker, () => addition + "\n" + marker);
}

export function protectSubmittedStockPopup(source: string) {
  const start = "    if (!managed(active)) return legacyFinish(active, outcome, message, evidence);";
  let patched = insertBefore(source, start, '    if (evidence.code === "HF86_TRUSTED_CLICK_POPUP_TIMEOUT") await saves;');
  patched = insertBefore(patched, "    const completed = live.stockStateGroupReceiptsHf72 || [];", `    // The list timeout can arrive after the original popup has already submitted.
    // Leave the same assignment with its existing result watcher. Never redispatch here.
    if (evidence.code === "HF86_TRUSTED_CLICK_POPUP_TIMEOUT" && live.status === "RUNNING" && live.stage === "WAIT_A21_RESULT") {
      const popup = live.workTabs?.A21_POPUP?.tabId;
      if (Number.isInteger(live.workTabs?.A21_LIST?.tabId) && plan.exactReceipt(live, { tab: { id: popup } }, { exactOwnerA21PopupTabId: popup })) {
        scheduleReconciliation(live.job.jobId);
        return { outcome: "PENDING", awaitingOriginalPopup: true };
      }
    }`);
  return patched;
}

// This message only reports whether an archived popup has finished using the browser.
// It cannot close a tab, resume an old submission, or mark a business operation accepted.
export function addArchivedPopupProbe(source: string) {
  return insertBefore(source, "  async function watchResultHf87(trigger)", `  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "SHOPLING_INSPECT_ARCHIVED_POPUP") return;
    const ops = chrome.runtime.getManifest().content_scripts.find(row => row.js.includes("content-ops-v025.js"));
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !ops?.matches.includes(new URL(sender.url).origin + "/*")) return;
    const popup = message.popupTabId;
    const frame = message.popupFrameId;
    if (!Number.isSafeInteger(popup) || popup <= 0 || !Number.isSafeInteger(frame) || frame < 0) return;
    async function snapshot() {
      if ((await loadActive())?.status === "RUNNING") return "";
      const owned = (await chrome.tabs.query({})).filter(tab => tab.id === popup || tab.openerTabId === popup);
      if (!owned.length) return "closed";
      const terminals = [];
      for (const tab of owned) {
        if (!shoplingUrlHf87(tab.url)) return "";
        const observation = await chrome.scripting.executeScript({
          target: { tabId: tab.id, ...(tab.id === popup ? { frameIds: [frame] } : { allFrames: true }) }, func: probeResultDocumentHf87,
        });
        const receipts = observation.filter(row => row.result?.terminal);
        if (!receipts.length && tab.id !== popup) return "";
        for (const row of receipts) terminals.push([tab.id, row.frameId, row.result.signature].join(":"));
      }
      return terminals.length ? "terminal:" + terminals.sort().join("|") : "";
    }
    void (async () => {
      const first = await snapshot();
      if (!first) return false;
      await new Promise(resolve => setTimeout(resolve, 700));
      return await snapshot() === first;
    })().then(ended => respond({ ended }), () => respond({ ended: false }));
    return true;
  });`);
}
