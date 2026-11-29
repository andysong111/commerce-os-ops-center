// Runs only on the Commerce OS production origin, including its tracker iframe.
(() => {
  const event = "commerce-os-lookup-offer-seller";
  async function lookup({ detail }) {
    if (!detail || typeof detail.id !== "string" || !/^[\w-]{1,80}$/.test(detail.id) || !/^\d{6,20}$/.test(detail.offerId)) return;
    const { id, offerId } = detail;
    let result;
    try { result = await chrome.runtime.sendMessage({ type: "COMMERCE_OS_LOOKUP_OFFER_SELLER", offerId }); }
    catch { result = { status: "unknown" }; }
    document.dispatchEvent(new CustomEvent(event + "-result", { detail: { id, offerId, result } }));
  }

  function start() {
    if (document.documentElement.dataset.commerceOsSellerReader === "1") return;
    document.addEventListener(event, lookup);
    document.documentElement.dataset.commerceOsSellerReader = "1";
  }
  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
