// Only the authenticated Ops content script is installed on these origins.
window.addEventListener("message", async (event) => {
  const data = event.data;
  if (event.source !== window || event.origin !== location.origin || window !== window.top ||
      data?.type !== "COMMERCE_OS_INSPECT_ARCHIVED_STOCK_POPUP" || typeof data.requestId !== "string") return;
  const { requestId, popupTabId, popupFrameId } = data;
  try {
    const result = await chrome.runtime.sendMessage({ type: "SHOPLING_INSPECT_ARCHIVED_POPUP", popupTabId, popupFrameId });
    window.postMessage({ type: "COMMERCE_OS_ARCHIVED_STOCK_POPUP_STATUS", requestId, popupTabId, popupFrameId,
      ended: result?.ended === true }, location.origin);
  } catch {
    window.postMessage({ type: "COMMERCE_OS_ARCHIVED_STOCK_POPUP_STATUS", requestId, popupTabId, popupFrameId, ended: false }, location.origin);
  }
});
