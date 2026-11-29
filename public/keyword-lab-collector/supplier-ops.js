// Runs only on the Commerce OS production origin, including its tracker iframe.
(() => {
  const event = "commerce-os-lookup-offer-seller";
  const ready = () => { document.documentElement.dataset.commerceOsSellerReader = "1"; };
  if (document.documentElement) ready();
  else document.addEventListener("DOMContentLoaded", ready, { once: true });
  document.addEventListener(event, async ({ detail }) => {
    if (!detail || typeof detail.id !== "string" || !/^[\w-]{1,80}$/.test(detail.id) || !/^\d{6,20}$/.test(detail.offerId)) return;
    const { id, offerId } = detail;
    let result;
    try { result = await chrome.runtime.sendMessage({ type: "COMMERCE_OS_LOOKUP_OFFER_SELLER", offerId }); }
    catch { result = { status: "unknown" }; }
    document.dispatchEvent(new CustomEvent(event + "-result", { detail: { id, offerId, result } }));
  });
})();
