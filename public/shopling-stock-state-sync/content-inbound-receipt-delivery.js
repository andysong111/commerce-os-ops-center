(() => {
  if (window !== window.top) return;
  const prefix = "inboundReceipt:" + location.origin + "/";
  const storage = chrome.storage.local;
  const pending = new Set();
  const busy = new Set();
  let retryTimer;

  async function deliver(key) {
    const body = (await storage.get(key))[key];
    if (!body) { pending.delete(key); return; }
    if (key !== prefix + body.draftId + "/" + body.jobId || body.receiptDelivery !== true) return;
    const response = await fetch("/api/china-order-manager/receipt-on-sale", {
      method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(20000),
      headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) return;
    const ack = await response.json();
    if (ack?.ok !== true || ack.outcome !== "SUCCEEDED") return;
    // A waiting tab can now recover the worker's exact terminal message without a new START.
    window.postMessage({ type: "COMMERCE_OS_INBOUND_RECEIPT_SAVED", draftId: body.draftId,
      jobId: body.jobId, barcode: body.barcode }, location.origin);
    await storage.remove(key);
    pending.delete(key);
  }
  async function flush(key) {
    if (busy.has(key)) return;
    busy.add(key);
    try {
      if (navigator.locks) await navigator.locks.request(key, { ifAvailable: true }, lock => lock && deliver(key));
      else await deliver(key);
    } catch { /* Retain until Ops acknowledges this exact receipt. */ }
    finally {
      busy.delete(key);
      if (pending.size && !retryTimer) retryTimer = setTimeout(() => {
        retryTimer = undefined;
        for (const item of pending) void flush(item);
      }, 15000);
    }
  }
  function enqueue(key) {
    if (!key.startsWith(prefix)) return;
    pending.add(key);
    void flush(key);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue) enqueue(key);
      else pending.delete(key);
    }
  });
  async function recover() {
    const keys = storage.getKeys ? await storage.getKeys() : Object.keys(await storage.get(null));
    for (const key of keys) enqueue(key);
  }
  const resume = () => { void recover().catch(() => {}); };
  window.addEventListener("online", resume);
  window.addEventListener("pageshow", resume);
  resume();
})();
