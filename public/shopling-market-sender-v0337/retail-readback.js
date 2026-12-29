// Both extensions ask only whether this exact product was independently verified.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "commerce-os-retail-options-ready") return;
  if (sender.id !== chrome.runtime.id || !sender.tab?.id || sender.frameId !== 0 ||
      !/^https:\/\/(?:a|kt)\.shopling\.co\.kr\/prodlinkage\/goods_mallReg_preProdChoice\.phtml(?:[?#]|$)/i.test(sender.url || "")) {
    reply({ready:false});
    return;
  }
  const {goodsKey, ptnGoodsCd, launchItemId, profile} = message;
  const identity = {goodsKey, ptnGoodsCd, launchItemId, profile};
  fetch("https://commerce-os-ops-center.vercel.app/api/shopling-account-title-bridge/pipeline", {
    method:"POST", credentials:"omit", cache:"no-store", redirect:"error", signal:AbortSignal.timeout(8000),
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...identity, bridge:"v0.5.0", action:"retail-options-ready"})
  }).then(async r => r.ok && (await r.json()).ready === true)
    .then(ready => reply({...identity,ready}), () => reply({ready:false}));
  return true;
});