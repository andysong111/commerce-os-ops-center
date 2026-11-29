(() => {
  const prod = "https://commerce-os-ops-center.vercel.app";
  const pending = new Map();
  const unknown = () => ({ status: "unknown" });
  const detailUrl = (id) => "https://detail.1688.com/offer/" + id + ".html";

  function isOffer(url, id) {
    try {
      const value = new URL(url);
      return value.origin === "https://detail.1688.com" && !value.username && !value.password &&
        value.pathname.replace(/\/$/, "") === "/offer/" + id + ".html";
    } catch { return false; }
  }

  async function readTab(tabId, id) {
    let prior;
    for (let attempt = 0; attempt < 16; attempt++) {
      const current = await chrome.tabs.get(tabId);
      if ((current.url && current.url !== "about:blank" && !isOffer(current.url, id)) ||
          (current.pendingUrl && !isOffer(current.pendingUrl, id))) return unknown();
      let value;
      try {
        value = await chrome.tabs.sendMessage(tabId, { type: "COMMERCE_OS_READ_OFFER_SELLER", offerId: id }, { frameId: 0 });
      } catch { /* The product document can still be loading. */ }
      if (value?.offerId === id && isOffer(value.detailUrl, id) && ["shop", "name"].includes(value.status)) {
        if (prior && prior.shop === value.shop && prior.name === value.name && prior.status === value.status) return value;
        prior = value;
      } else { prior = undefined; }
      await new Promise((done) => setTimeout(done, 450));
    }
    return unknown();
  }

  async function inspectActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const id = tab?.url?.match(/^https:\/\/detail\.1688\.com\/offer\/(\d{6,20})\.html(?:[/?#]|$)/)?.[1];
    if (!id || !isOffer(tab.url, id)) return { status: "not-product" };
    return { ...await readTab(tab.id, id), offerId: id };
  }

  async function resolveOffer(id, windowId) {
    const candidates = await chrome.tabs.query({ windowId, url: "https://detail.1688.com/offer/*" });
    const existing = candidates.find((tab) => isOffer(tab.url, id) && tab.active)
      || candidates.find((tab) => isOffer(tab.url, id));
    const tab = existing || await chrome.tabs.create({ windowId, url: detailUrl(id), active: false });
    let userKeptTab = false;
    const activated = (info) => { if (info.tabId === tab.id) userKeptTab = true; };
    if (!existing) chrome.tabs.onActivated.addListener(activated);
    try {
      return await readTab(tab.id, id);
    } finally {
      if (!existing) {
        try {
          const current = await chrome.tabs.get(tab.id).catch(() => null);
          if (!userKeptTab && current && !current.active && isOffer(current.url, id) && (!current.pendingUrl || isOffer(current.pendingUrl, id))) {
            await chrome.tabs.remove(tab.id).catch(() => {});
          }
        } finally { chrome.tabs.onActivated.removeListener(activated); }
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === "COMMERCE_OS_INSPECT_ACTIVE_SELLER" && sender.id === chrome.runtime.id &&
        sender.url === chrome.runtime.getURL("supplier-check.html")) {
      inspectActiveTab().then(reply, () => reply(unknown()));
      return true;
    }
    if (message?.type !== "COMMERCE_OS_LOOKUP_OFFER_SELLER") return false;
    const id = message.offerId;
    if (sender.id !== chrome.runtime.id || sender.origin !== prod || !sender.tab?.url?.startsWith(prod + "/") ||
        !Number.isInteger(sender.tab.windowId) || typeof id !== "string" || !/^\d{6,20}$/.test(id)) {
      reply(unknown());
      return false;
    }
    const key = sender.tab.windowId + "/" + id;
    if (!pending.has(key)) {
      if (pending.size >= 3) { reply({ status: "busy" }); return false; }
      pending.set(key, resolveOffer(id, sender.tab.windowId).catch(unknown).finally(() => pending.delete(key)));
    }
    pending.get(key).then(reply);
    return true;
  });
})();
