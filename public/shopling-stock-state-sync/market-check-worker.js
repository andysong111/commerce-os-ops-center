// HF109. Only this worker's own short-lived list tab is eligible. No assignment, popup or send.
(() => {
  const OP = "STOCK_MARKET_CHECK_109";
  const path = "/prodlinkage/goods_prod_join_list.phtml";
  const roots = ["https://kt.shopling.co.kr", "https://a.shopling.co.kr"];
  let reading = false;

  async function readList(keys, url) {
    if (location.href !== url || document.readyState !== "complete") return { error: "scope" };
    const field = document.querySelector('[name="srch_txt"]'),
      form = field?.form;
    if (!form || document.querySelector("input[type=password]")) return { error: "login" };
    const endpoint = new URL(location.pathname, location.origin);
    const action = new URL(form.getAttribute("action") || endpoint, location.href);
    if (
      action.origin !== endpoint.origin ||
      action.pathname !== endpoint.pathname ||
      form.querySelector("input[name='prod_join_chk[]']:checked")
    )
      return { error: "scope" };
    const norm = (v) =>
      String(v ?? "")
        .normalize("NFKC")
        .replace(/\s+/g, "");
    function select(s, label) {
      const options = [...(s?.options ?? [])].filter((o) => norm(o.text) === label && !o.disabled);
      if (options.length !== 1 || s.disabled || s.multiple) throw Error("scope");
      s.value = options[0].value;
      s.dispatchEvent(new Event("change", { bubbles: true }));
      if (s.selectedOptions[0] !== options[0]) throw Error("scope");
    }
    const all = form.querySelector("#all_srch_no_term_btn");
    const sizes = [...form.querySelectorAll("select")].filter((s) =>
      ["100", "200", "500"].every((n) => [...s.options].some((o) => norm(o.text) === n)),
    );
    if (!all || sizes.length !== 1 || all.type !== "checkbox") return { error: "scope" };
    if (!all.checked) all.click();
    select(form.elements.srch_tp, "샵플링상품코드");
    select(form.elements.srch_match, "OR검색");
    select(sizes[0], "500");
    field.value = keys.join(",");
    const data = new FormData(form);
    if (
      !all.checked ||
      data.get("srch_match") !== "or" ||
      data.get("srch_txt") !== keys.join(",") ||
      data.has("prod_join_chk[]") ||
      data.get(sizes[0].name) !== sizes[0].value
    )
      return { error: "scope" };
    const params = new URLSearchParams(data);
    const post = form.method.toLowerCase() === "post";
    if (!post) endpoint.search = params.toString();
    const res = await fetch(endpoint, {
      method: post ? "POST" : "GET",
      body: post ? params : undefined,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(18000),
    });
    if (!res.ok || res.url !== endpoint.href || location.href !== url) return { error: "scope" };
    const raw = await res.arrayBuffer();
    if (raw.byteLength > 16000000) return { error: "scope" };
    const html = new TextDecoder(document.characterSet).decode(raw);
    // Inert template: returned scripts, forms and subresources never run.
    const template = document.createElement("template");
    template.innerHTML = html;
    const doc = template.content;
    const query = doc.querySelector('[name="srch_txt"]');
    if (doc.querySelector("input[type=password]") || !query?.form) return { error: "login" };
    const search = query.form,
      mode = search.elements.srch_match;
    if (
      query.value.replace(/\s/g, "") !== keys.join(",") ||
      mode?.value !== "or" ||
      norm(search.elements.srch_tp?.selectedOptions?.[0]?.text) !== "샵플링상품코드" ||
      !search.querySelector("#all_srch_no_term_btn")?.checked
    )
      return { error: "scope" };
    const clean = (node) => node?.textContent.replace(/\s+/g, " ").trim() || "";
    const count = clean(doc).match(/총\s*조회수\s*[:：]?\s*([\d,]+)\s*건/);
    const boxes = [...doc.querySelectorAll("input[type=checkbox][name='prod_join_chk[]']")];
    if (!count || Number(count[1].replaceAll(",", "")) !== boxes.length || boxes.length > 500)
      return { error: "scope" };
    const rows = [],
      seen = new Set();
    for (const box of boxes) {
      const tr = box.closest("tr"),
        c = tr?.cells;
      const header = [...tr.closest("table").rows].find(
        (r) =>
          norm(r.cells[4]?.textContent).includes("샵플링상품코드") &&
          norm(r.cells[3]?.textContent).includes("쇼핑몰명"),
      );
      if (
        !header ||
        c.length !== 14 ||
        !norm(header.cells[13]?.textContent).includes("전송") ||
        !/^\d+$/.test(box.value) ||
        seen.has(box.value) ||
        !clean(c[2]).startsWith(box.value)
      )
        return { error: "scope" };
      seen.add(box.value);
      const links = [...c[4].querySelectorAll("a")].map(clean);
      const key = links[0],
        code = links.length > 1 ? links.at(-1) : clean(c[4]).split(/\s+/).at(-1);
      if (!keys.includes(key)) return { error: "scope" };
      const stamps = [...clean(c[10]).matchAll(/(20\d\d)(\d\d)(\d\d)\s*(\d\d):(\d\d)/g)];
      const stamp = stamps.at(-1);
      const time = stamp ? Date.UTC(+stamp[1], +stamp[2] - 1, +stamp[3], +stamp[4] - 9, +stamp[5]) : 0;
      const kind = clean(c[12]).match(/^(상태|옵션)/)?.[1];
      const flags = norm(c[13].textContent).toUpperCase();
      const optionFlag = flags.match(/옵션([OX△])/)?.[1] || "△";
      const flag = kind ? flags.match(new RegExp(kind + "([OX△])"))?.[1] : null;
      const next = tr.nextElementSibling;
      const failure =
        flag === "X" && norm(next?.cells[0]?.textContent).includes("전송실패내용")
          ? clean(next.cells[1]).slice(0, 400)
          : "";
      rows.push({
        id: box.value,
        key,
        code,
        optionFlag,
        time: kind ? time : 0,
        option: kind === "옵션",
        flag: flag || "△",
        sale: clean(c[8]).match(/^(품절|판매중|판매종료|대기)/)?.[1] || "",
        failure,
      });
    }
    return { rows };
  }

  async function observe(keys) {
    if (reading) return { error: "busy" };
    reading = true;
    let tab, url;
    try {
      if ((await loadActive())?.status === "RUNNING") return { error: "busy" };
      const open = await chrome.tabs.query({ url: roots.map((r) => r + "/*") });
      const root = roots.find((r) => open.some((t) => t.url?.startsWith(r + "/")));
      if (!root) return { error: "login" };
      url = root + path + "#stock-read-" + crypto.randomUUID();
      tab = await chrome.tabs.create({ url, active: false });
      for (let i = 0; i < 50; i++) {
        await new Promise((done) => setTimeout(done, 250));
        const live = await chrome.tabs.get(tab.id);
        if (live.status !== "complete" || live.pendingUrl) continue;
        if (live.url !== url) return { error: "login" };
        if ((await loadActive())?.status === "RUNNING") return { error: "busy" };
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] },
          func: readList,
          args: [keys, url],
        });
        return (results.length === 1 && results[0].frameId === 0 && results[0].result) || { error: "scope" };
      }
      return { error: "scope" };
    } finally {
      if (tab?.id) {
        const live = await chrome.tabs.get(tab.id).catch(() => null);
        if (live?.url === url && !live.active && !live.pendingUrl)
          await chrome.tabs.remove(tab.id).catch(() => null);
      }
      reading = false;
    }
  }
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (
      msg?.type !== OP ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      !/^https:\/\/commerce-os-ops-center\.vercel\.app\/china-order-manager\/stock-control\/?(?:[?#]|$)/.test(
        sender.url,
      )
    )
      return;
    const keys = msg.keys;
    if (
      !Array.isArray(keys) ||
      !keys.length ||
      keys.length > 12 ||
      new Set(keys).size !== keys.length ||
      !keys.every((k) => typeof k === "string" && /^\d{1,16}$/.test(k))
    )
      return;
    observe(keys).then(respond, () => respond({ error: "scope" }));
    return true;
  });
})();
