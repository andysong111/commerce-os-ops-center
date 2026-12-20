(() => {
  const type = "STOCK_MARKET_CHECK_109";
  let busy = false;
  window.addEventListener("message", async (event) => {
    const msg = event.data;
    if (
      event.source !== window ||
      event.origin !== location.origin ||
      msg?.type !== type ||
      !/^\/china-order-manager\/stock-control\/?$/.test(location.pathname) ||
      typeof msg.nonce !== "string" ||
      !/^[a-f0-9-]{36}$/.test(msg.nonce)
    )
      return;
    const post = (result) =>
      window.postMessage({ type: type + "_RESULT", nonce: msg.nonce, result }, location.origin);
    if (busy) return post({ error: "busy" });
    busy = true;
    try {
      post((await chrome.runtime.sendMessage({ type, keys: msg.keys })) || { error: "extension" });
    } catch {
      post({ error: "extension" });
    } finally {
      busy = false;
    }
  });
  document.documentElement.dataset.stockMarketCheck = "109";
})();
