// Read only the visible seller card belonging to this exact product page.
(() => {
  const readType = "COMMERCE_OS_READ_OFFER_SELLER";
  const recommendation = '[class*="recommend" i],[id*="recommend" i],[data-module*="recommend" i],[aria-label*="推荐"],[class*="advertis" i]';
  const nameSelector = '[class*="company-name" i],[class*="companyName" i],[class*="shop-name" i],[class*="shopName" i],[class*="seller-name" i],[class*="sellerName" i]';
  const metrics = ["店铺回头率", "店铺服务分", "综合履约率", "店铺好评率", "品质达标率"];
  const controls = /^(关注|已关注|客服)$/u;
  const nameEnding = /(?:公司|商行|经销处|工作室|贸易部|经营部|制品厂|加工厂|玩具厂|工厂|旗舰店|专营店)$/u;
  const visible = (el) => !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
  const clean = (value) => String(value || "").trim().replace(/\s+/gu, " ");
  const eligibleName = (value) => value.length >= 2 && value.length <= 100 && !/^(?:关注|已关注|客服|商品|店铺|首页|进店|进入店铺|店铺首页|全部商品|查看全部商品)$/u.test(value);

  const hostModule = import(chrome.runtime.getURL("supplier-shop.mjs"));

  function shopHost(anchor, sellerStoreHost) {
    try {
      const url = new URL(anchor.href);
      return sellerStoreHost(url);
    } catch { return ""; }
  }

  function sellerCard(control, offerId) {
    for (let el = control.parentElement; el && el !== document.body; el = el.parentElement) {
      const text = el.innerText || "";
      if (text.length > 800 || el.closest(recommendation)) return null;
      if (!text.includes("客服") || !text.includes("关注") || metrics.filter((metric) => text.includes(metric)).length < 2) continue;
      const anchors = Array.from(el.querySelectorAll("a[href]")).filter(visible);
      if (anchors.some((a) => {
        const other = a.pathname?.match(/^\/offer\/(\d+)\.html\/?$/i);
        return other && other[1] !== offerId;
      })) return null;
      return el;
    }
    return null;
  }

  function inspect(offerId, sellerStoreHost) {
    const page = new URL(location.href);
    const pathId = page.pathname.match(/^\/offer\/(\d{6,20})\.html\/?$/)?.[1];
    const unknown = { status: "unknown" };
    if (page.origin !== "https://detail.1688.com" || pathId !== offerId || window !== window.top) return unknown;
    if ([...document.querySelectorAll('input[type=password],iframe[src*="captcha" i],[role=dialog][aria-label*="验证"]')].some(visible)) return unknown;

    const cards = new Set();
    let purchaseControl = false;
    for (const el of document.querySelectorAll("a,button,span,div,[role=button]")) {
      const ownText = el.childElementCount ? [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent).join("") : el.textContent;
      const text = clean(ownText).replace(/^[+＋]\s*/u, "");
      if (/^(立即下单|立即订购|立即购买|加采购车|加入采购车|加入进货单)$/u.test(text) && visible(el) && !el.closest(recommendation)) purchaseControl = true;
      if (!controls.test(text) || !visible(el)) continue;
      const card = sellerCard(el, offerId);
      if (card) cards.add(card);
    }
    if (!purchaseControl || cards.size !== 1) return unknown;
    const card = [...cards][0];
    const anchors = [...card.querySelectorAll("a[href]")].filter((el) => visible(el) && !el.closest(recommendation));
    const storeOf = (anchor) => shopHost(anchor, sellerStoreHost);
    const shopLinks = anchors.filter(storeOf);
    if (new Set(shopLinks.map(storeOf)).size > 1) return unknown;
    const sellerLinks = shopLinks.filter((a) => a.closest(nameSelector) || a.querySelector(nameSelector) ||
      nameEnding.test(clean(a.innerText)) || /^(进店|进入店铺|店铺首页|全部商品|商品)$/u.test(clean(a.innerText)));
    const named = [...card.querySelectorAll(nameSelector), ...sellerLinks]
      .filter((el) => visible(el) && !el.closest(recommendation)).map((node) => clean(node.innerText)).filter(eligibleName);
    const names = new Set(named.length ? named : card.innerText.split(/\n+/)
      .map(clean).filter((line) => eligibleName(line) && nameEnding.test(line)));
    if (names.size > 1) return unknown;
    const shop = sellerLinks.length ? storeOf(sellerLinks[0]) : "";
    const name = [...names][0] || "";
    if (!shop && !name) return unknown;
    return { status: shop ? "shop" : "name", offerId, detailUrl: page.origin + page.pathname, shop, name };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== readType || !/^\d{6,20}$/.test(msg.offerId)) return false;
    hostModule.then(({ sellerStoreHost }) => reply(inspect(msg.offerId, sellerStoreHost))).catch(() => reply({ status: "unknown" }));
    return true;
  });
})();
