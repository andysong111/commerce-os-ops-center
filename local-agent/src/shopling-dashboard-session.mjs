// Runs in the work browser. Only ordinary, same-origin dashboard documents are read.
export async function readDashboardAccount(origin, accounts) {
  if (location.origin !== origin) return { reason: "SHOPLING_SESSION_CHECK_FAILED" };
  const seen = new Set();
  const pending = [new URL("/main.phtml", origin)];
  while (pending.length && seen.size < 8) {
    const url = pending.shift();
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    const response = await fetch(url.href, {
      mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "follow",
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return { reason: "SHOPLING_SESSION_CHECK_FAILED" };
    const finalUrl = new URL(response.url);
    if (finalUrl.origin !== origin) return { reason: "SHOPLING_SESSION_CHECK_FAILED" };
    if (finalUrl.pathname === "/login.phtml") return { reason: "LOGIN_REQUIRED" };
    if (finalUrl.pathname !== "/main.phtml") return { reason: "SHOPLING_SESSION_CHECK_FAILED" };
    const bytes = await response.arrayBuffer();
    const charset = response.headers.get("content-type")?.match(/charset=([\w-]+)/i)?.[1] || "euc-kr";
    const html = new TextDecoder(charset).decode(bytes);
    // Parse into an inert template. No page script, frame or image is loaded.
    const template = document.createElement("template");
    template.innerHTML = html;
    const doc = template.content;
    const scripts = [...doc.querySelectorAll("script")];
    const login = doc.querySelector('input[type="password"]') || (html.length < 4096 && scripts.some(script =>
      /(?:location(?:\.href)?\s*=|location\.(?:replace|assign)\s*\()\s*["'](?:https:\/\/[\w.-]+)?\/login\.phtml/i.test(script.textContent)));
    if (login) return { reason: "LOGIN_REQUIRED" };
    for (const node of doc.querySelectorAll("script,style,noscript")) node.remove();
    const text = doc.textContent || "";
    const accountIds = Array.from(text.matchAll(/\[\s*([\w.@-]+)\s*\]/g), match => match[1]);
    const matches = accounts.filter(account => accountIds.includes(account));
    if (matches.length === 1 && /로그아웃|logout/i.test(text)) return { ready: true, matchedAccount: matches[0], reason: "AUTHENTICATED" };
    if (matches.length > 1 || /\[\s*[\w.@-]+\s*\]/.test(text) && /로그아웃/.test(text)) return { reason: "ACCOUNT_NOT_CONFIRMED" };
    for (const frame of doc.querySelectorAll("frame[src],iframe[src]")) {
      const child = new URL(frame.getAttribute("src"), url);
      if (child.origin === origin && child.pathname === "/main.phtml") pending.push(child);
    }
  }
  return { reason: "SHOPLING_SESSION_CHECK_FAILED" };
}

export async function verifyDashboardSession(config, accounts, { listChromeTargets, shoplingTargets, withCdpTarget }) {
  const listing = await listChromeTargets(config);
  if (!listing.available) return { ready: false, reason: "CHROME_CDP_UNAVAILABLE" };
  const targets = shoplingTargets(listing.targets || [], config.shoplingOrigins);
  const login = targets.filter(t => new URL(t.url).pathname === "/login.phtml");
  const summary = { ready: false, matchedAccount: null, matchedTargetId: null, allowedAccounts: accounts,
    tabCount: targets.length, loginTabCount: login.length };
  if (!targets.length) return { ...summary, reason: "ACCOUNT_NOT_CONFIRMED" };
  // A suspended old tab cannot veto a responsive login tab in the same account browser.
  const ordered = [...new Set([...login, ...targets])];
  const origin = new URL(ordered[0].url).origin;
  if (ordered.some(t => new URL(t.url).origin !== origin)) return { ...summary, reason: "SHOPLING_SESSION_CHECK_FAILED" };
  for (const target of ordered.filter(t => new URL(t.url).origin === origin).slice(0, 3)) {
    try {
      const evidence = await withCdpTarget(target, async session => {
        const { result } = await session.send("Runtime.evaluate", {
          expression: "(" + readDashboardAccount.toString() + ")(" + JSON.stringify(origin) + "," + JSON.stringify(accounts) + ")",
          awaitPromise: true, returnByValue: true,
        }, 10000);
        return result?.value;
      });
      if (evidence?.reason) return { ...summary, ...evidence, matchedTargetId: evidence.ready ? target.id : null };
    } catch { /* Try another same-origin tab if this renderer is unavailable. */ }
  }
  return { ...summary, reason: "SHOPLING_SESSION_CHECK_FAILED" };
}
