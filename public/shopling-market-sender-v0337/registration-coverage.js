(function () {
  "use strict";
  const rules = /*__MARKET_RULES__*/{};
  const norm = s => String(s ?? "").normalize("NFKC").replace(/\s+/g, "");
  async function digest(s) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(norm(s)));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
  }
  const visible = e => e.isConnected && e.getClientRects().length > 0 &&
    e.ownerDocument.defaultView.getComputedStyle(e).visibility !== "hidden";
  const cells = row => Array.from(row.cells, c => norm(c.textContent));
  function applies(task) {
    return Object.hasOwn(rules, task.profile) || Object.values(rules).some(r =>
      r.group === task.productGroupKey || r.prefix === task.searchCode || task.ptnGoodsCd?.startsWith(r.prefix + "_"));
  }
  function scope(task) {
    const rule = rules[task.profile];
    return rule && (!task.productGroupKey || task.productGroupKey === rule.group) &&
      (!task.searchCode || task.searchCode === rule.prefix) && task.ptnGoodsCd?.startsWith(rule.prefix + "_") ? rule : null;
  }
  // Match account cells inside the mall row. A shared login alone is insufficient.
  async function choose(task, inputs, apply) {
    const rule = scope(task);
    const boxes = [...new Set(inputs)];
    if (!rule || boxes.length < rule.rows.length || boxes.length > 200) return null;
    const evidence = await Promise.all(boxes.map(async box => {
      const tr = box.closest("tr");
      if (!tr || box.type !== "checkbox" || !box.isConnected || box.disabled) return null;
      const fields = cells(tr);
      const codes = [...new Set(tr.innerHTML.match(/SMALL_\d{5}/g) || [])];
      const accounts = await Promise.all(fields.filter(Boolean).map(digest));
      const matches = rule.rows.filter(row =>
        (codes.length ? codes.length === 1 && codes[0] === row.key : row.names.some(n => fields.includes(norm(n)))) &&
        row.accounts.some(a => accounts.includes(a)));
      if (matches.length !== 1) return null;
      return {box, key: matches[0].key, tr, fields, codes};
    }));
    const selected = evidence.filter(Boolean);
    if (selected.length !== rule.rows.length || new Set(selected.map(e => e.key)).size !== rule.rows.length) return null;
    const wanted = new Set(selected.map(e => e.box));
    if (boxes.some(b => b.checked && !wanted.has(b))) return null;
    const stable = () => selected.every(e => e.box.isConnected && !e.box.disabled &&
      e.box.closest("tr") === e.tr && JSON.stringify(cells(e.tr)) === JSON.stringify(e.fields) &&
      [...new Set(e.tr.innerHTML.match(/SMALL_\d{5}/g) || [])].join() === e.codes.join());
    if (!stable()) return null;
    if (apply === "probe") return selected.every(e => visible(e.box)) ? true : null;
    if (apply) for (const box of wanted) {
      if (!box.checked && visible(box)) box.click();
    }
    if (!stable() || boxes.some(b => b.checked !== wanted.has(b))) return null;
    return {selectedCount: wanted.size, totalCheckboxCount: wanted.size, selected:[...wanted]};
  }

  function label(radio) {
      if (radio.labels?.length === 1) return norm(radio.labels[0].textContent);
      if (radio.labels?.length) return "";
      let value = "";
      for (let node = radio.nextSibling; node; node = node.nextSibling) {
        if (/^(BR|INPUT|SELECT|LABEL)$/.test(node.tagName) || node.querySelector?.("input,select")) break;
        value += node.textContent || "";
      }
      return norm(value);
  }

  // Only the two retail groups use the shared Coupang/Toss switch. The receipt
  // must come from the independent product readback, never from the A18 preset.
  async function retailOptions(task, doc, button) {
    const rule = scope(task);
    if (!rule?.group.startsWith("retail")) return !/^(소매|SM)/.test(task.profile || "") &&
      !/^SM/.test(task.searchCode || "") && !/^SM/.test(task.ptnGoodsCd || "") &&
      !/^retail/.test(task.productGroupKey || "") ? () => true : null;
    if (!button?.isConnected || !/^\d{5,9}$/.test(task.goodsKey) || !task.launchItemId) return null;
    const {goodsKey, ptnGoodsCd, launchItemId, profile} = task;
    const proof = await globalThis.chrome?.runtime?.sendMessage({
      type:"commerce-os-retail-options-ready", goodsKey, ptnGoodsCd, launchItemId, profile
    }).catch(() => null);
    if (proof?.ready !== true || proof.goodsKey !== goodsKey || proof.ptnGoodsCd !== ptnGoodsCd ||
        proof.profile !== profile || proof.launchItemId !== launchItemId) return null;
    function one(type, pattern) {
      const hits = [...doc.querySelectorAll('input[type="' + type + '"]')].filter(c => visible(c) && pattern.test(label(c)));
      const c = hits[0];
      return hits.length === 1 && c.form === button.form && !c.disabled && !c.matches(":disabled") ? c : null;
    }
    const read = () => [
      one("radio", /^옵션명$/), one("radio", /^쇼핑몰별옵션명$/),
      one("checkbox", /^쇼핑몰옵션\(쿠팡·토스\)$/),
      one("checkbox", /^이미등록되었거나전송중인쇼핑몰계정은제외하고등록$/)
    ];
    const active = read();
    const [normal, custom, shared, exclude] = active;
    if (!normal?.name || normal.name !== custom?.name || !shared || !exclude?.checked ||
        !button.isConnected || button.disabled) return null;
    const others = () => [...doc.querySelectorAll('input[type="radio"],input[type="checkbox"],select')]
      .filter(c => !active.includes(c));
    const rest = others().map(c => [c, c.checked, c.value, c.disabled, c.name]);
    const initial = active.map(c => [c.value,c.name]);
    const intact = () => button.isConnected && !button.disabled && !button.matches(":disabled") &&
      task.goodsKey === goodsKey && task.ptnGoodsCd === ptnGoodsCd && task.profile === profile &&
      task.launchItemId === launchItemId && scope(task) === rule &&
      read().every((c,i) => c === active[i] && c.value === initial[i][0] && c.name === initial[i][1]) &&
      exclude.checked && normal.name === custom.name && others().length === rest.length &&
      rest.every(([c,checked,value,disabled,name]) => c.isConnected && c.checked === checked &&
        c.value === value && c.disabled === disabled && c.name === name);
    if (!normal.checked) normal.click();
    if (!intact() || !normal.checked || custom.checked) return null;
    if (!shared.checked) shared.click();
    const verify = () => intact() && normal.checked && !custom.checked && shared.checked;
    return verify() ? verify : null;
  }

  // A18 notice 31579. Read the two transmission options, never the per-mall
  // category template. The first click may enable or replace the second group.
  function categoryMapping(doc, apply) {
    function find(pattern) {
      const matches = [...doc.querySelectorAll('input[type="radio"]')]
        .filter(r => visible(r) && pattern.test(label(r)));
      const r = matches[0];
      return matches.length === 1 && r.name && !r.disabled && !r.matches?.(":disabled") ? r : null;
    }
    const mapped = () => find(/^매핑된카테고리로전송(?:\(매핑된카테고리가자동선택되어집니다\.?\))?$/);
    const fallback = () => find(/^매핑된카테고리가없을시,?무시하고쇼핑몰기본정보의카테고리로전송$/);
    const first = mapped();
    if (!first) return false;
    if (apply && !first.checked) first.click();
    if (!first.checked || !first.isConnected) return false;
    const second = fallback();
    if (!second || first.form !== second.form || first.name === second.name) return false;
    if (apply && !second.checked) second.click();
    return first.checked && second.checked && (!apply || (first === mapped() && second === fallback() &&
      first.form === second.form && first.name !== second.name));
  }

  // The popup presents the selected accounts as "market/login" pairs, then
  // three independent columns. Do not override individual category templates.
  async function templates(task, doc, apply) {
    if (!applies(task)) return true;
    const rule = scope(task);
    if (!rule) return false;
    const shown = [...doc.querySelectorAll("td,th")].filter(visible);
    function header(pattern) {
      const hits = shown.filter(c => pattern.test(norm(c.textContent).replace(/[\[\]]/g, "")));
      return hits.length === 1 ? hits[0] : null;
    }
    const row = header(/^선택된쇼핑몰\/?ID$/i)?.closest("tr");
    if (!row) return false;
    const checks = [...row.querySelectorAll('input[type="radio"],input[type="checkbox"]')].filter(visible);
    const sellers = norm(row.textContent).replace(/^\[?선택된쇼핑몰\/?ID\]?/i,"");
    const target = rule.rows.find(r => r.key === rule.mall);
    if (checks.length !== rule.rows.length || checks.some(b => !b.checked)) return false;
    const selected = [];
    let rest = sellers;
    // Split at the next market label, not at spaces inside a seller login.
    const names = rule.rows.flatMap(r => r.names.map(n => norm(n) + "/"));
    while (rest) {
      const matches = rule.rows.filter(r => r.names.some(n => rest.startsWith(norm(n) + "/")));
      if (matches.length !== 1 || selected.includes(matches[0].key)) return false;
      const hit = matches[0];
      rest = rest.slice(rest.indexOf("/") + 1);
      const end = Math.min(rest.length, ...names.map(n => rest.indexOf(n)).filter(i => i >= 0));
      if (!end || !hit.accounts.includes(await digest(rest.slice(0,end)))) return false;
      selected.push(hit.key);
      rest = rest.slice(end);
    }
    if (selected.length !== rule.rows.length) return false;
    const index = selected.indexOf(target.key);
    const controls = [];
    // Retail 2 has no SSG template. Keep every saved basic and shipping choice.
    for (const [pattern, id] of rule.group === "retail2" ? [] : [[/^필수쇼핑몰기본정보$/,rule.basic],[/^선택2쇼핑몰배송정보$/,rule.shipping]]) {
      const bounds = header(pattern)?.getBoundingClientRect();
      if (!bounds) return false;
      const groups = [];
      for (const radio of doc.querySelectorAll('input[type="radio"]')) {
        if (!visible(radio)) continue;
        const rect = radio.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        if (rect.top < bounds.bottom || x <= bounds.left || x >= bounds.right) continue;
        if (!radio.name) return false;
        const last = groups.at(-1)?.[0];
        if (!last || last.name !== radio.name || last.form !== radio.form) {
          if (groups.some(g => g[0].name === radio.name && g[0].form === radio.form)) return false;
          groups.push([]);
        }
        groups.at(-1).push(radio);
      }
      if (groups.length !== selected.length) return false;
      const hits = [];
      for (const radio of groups[index]) {
        const tr = radio.closest("tr");
        if (!tr || tr.querySelectorAll('input[type="radio"]').length !== 1) return false;
        const fields = cells(tr);
        for (const [j, field] of fields.entries()) {
          if (field.startsWith(id) && fields[j+1] === "1" &&
              target.accounts.includes(await digest(field.slice(id.length)))) hits.push(radio);
        }
      }
      if (hits.length !== 1 || hits[0].disabled || !hits[0].value ||
          groups[index].some(c => c.checked && c !== hits[0])) return false;
      controls.push(hits[0]);
    }
    if (apply) for (const radio of controls) if (!radio.checked && visible(radio)) radio.click();
    return row.isConnected && sellers === norm(row.textContent).replace(/^\[?선택된쇼핑몰\/?ID\]?/i,"") &&
      checks.every(c => c.isConnected && c.checked) && controls.every(c => visible(c) && c.checked && !c.disabled);
  }
  globalThis.shoplingRegistrationCoverage = Object.freeze({applies, choose, templates, categoryMapping, retailOptions});
})();
