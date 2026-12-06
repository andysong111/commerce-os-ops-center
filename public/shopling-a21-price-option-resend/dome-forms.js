/* global chrome */
// These functions run in a single extension-owned Shopling document.
const domeForms = (() => {
  function product(item, action, original) {
    const u = new URL(location.href);
    const mode = action === "source" ? "modify" : "copy";
    if (self !== top || u.origin !== "https://kt.shopling.co.kr" || u.pathname !== "/prod/prodInfo.phtml" ||
        u.searchParams.get("prod_id") !== item.link.key || u.searchParams.get("mode") !== mode ||
        u.searchParams.get("popup") !== "Y" || item.cloneCode !== item.sourceCode + "_DOME_" + item.link.key) return false;
    const rows = [...document.querySelectorAll("tr")];
    const fields = document.querySelectorAll('input[name="ptn_goods_cd"]');
    const group = document.querySelector("#p_group1");
    const clean = t => String(t || "").replace(/\s+/g,"");
    const label = mode === "copy" ? "원상품코드" : "샵플링상품코드";
    const keyRows = rows.filter(r => clean(r.cells[0]?.innerText) === label && r.cells[1]?.innerText.trim().match(/^\d+\b/)?.[0] === item.link.key);
    if (keyRows.length !== 1 || fields.length !== 1 || !group || !/^도매[1-4]$/.test(item.group)) return false;
    const field = fields[0];
    const choices = [...document.querySelectorAll('select[id^=p_group],select[name=buying_cd],select[name=logis_cd]')];
    const nameOf = s => s.name || s.id;
    const snapshot = () => Object.fromEntries(choices.map(s => [nameOf(s),s.value]));
    const validGroup = () => [item.group+"번","실재고"+item.group+"번"].includes(clean(group.selectedOptions[0]?.textContent));
    if (action === "source") return field.value === item.sourceCode && validGroup() ? snapshot() : false;
    if (!original || field.disabled || field.readOnly || !choices.every(s => Object.hasOwn(original,nameOf(s))) ||
        Object.keys(original).length !== choices.length) return false;
    if (action === "check") {
      if (field.value !== item.sourceCode && field.value !== "") return false;
      for (const s of choices) {
        const value = original[nameOf(s)];
        if (s.value === value) continue;
        if (![...s.options].some(o => o.value === value)) return false;
        s.value = value;
        s.dispatchEvent(new Event("change",{bubbles:true}));
      }
      if (!validGroup()) return false;
      const checks = [...(field.closest("tr")?.querySelectorAll("input[type=button]") || [])].filter(
        e => e.value === "중복확인" && e.getAttribute("onclick")?.includes("chk_ptn_goods_cd") && !e.disabled);
      if (item.link.mall !== "SMALL_00069" || checks.length !== 1) return false;
      field.value = item.cloneCode;
      field.dispatchEvent(new Event("input",{bubbles:true}));
      field.dispatchEvent(new Event("change",{bubbles:true}));
      checks[0].click(); return true;
    }
    const saves = [...document.querySelectorAll('input[type=button]')].filter(e => e.value === "저장" &&
      e.getAttribute("onclick")?.replace(/\s/g,"") === "check_submit(frm);" && !e.disabled && e.getClientRects().length);
    if (!validGroup() || !choices.every(s => original[nameOf(s)] === s.value) || field.value !== item.cloneCode || saves.length !== 1) return false;
    if (action === "save") saves[0].click();
    return action === "save" || action === "verify";
  }

  function mapping(item, action, bytes) {
    const u = new URL(location.href);
    if (self !== top || u.origin !== "https://kt.shopling.co.kr") return false;
    const f = document.forms.namedItem("frm");
    if (!f) return false;
    const button = (root,label) => [...root.querySelectorAll('button,input[type=button],input[type=submit]')].filter(e =>
      (e.value || e.textContent.trim()) === label && !e.disabled && e.getClientRects().length);
    if (u.pathname === "/prodlinkage/goods_prod_mapping_upload.phtml" && u.searchParams.get("mode") === "bulk_info") {
      const target = new URL(f.action);
      const field = f.querySelector('input[type=file][name=prodFile]');
      const saves = button(document,"저장");
      if (target.origin !== u.origin || target.pathname !== "/prodlinkage/goods_prod_mapping_bulk_action.phtml" ||
          !field || saves.length !== 1 || !saves[0].getAttribute("onclick")?.includes("frm_submit")) return false;
      const filename = "dome-" + item.link.id + "-" + item.clone + ".xlsx";
      if (action === "file") {
        // Bytes originate in the native A25 selected-row export. Validate all identity cells here.
        const raw = Uint8Array.from(atob(bytes),c => c.charCodeAt(0));
        const out = globalThis.DomeWorkbook.replaceMappingKeys(raw,[item],
          xml => new DOMParser().parseFromString(xml,"application/xml"));
        if (out.count !== 1) return false;
        const dt = new DataTransfer();
        dt.items.add(new File([out.bytes],filename,{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}));
        field.files = dt.files;
        field.dispatchEvent(new Event("change",{bubbles:true}));
        return field.files.length === 1 && field.files[0].name === filename;
      }
      if (action === "upload" && field.files.length === 1 && field.files[0].name === filename) { saves[0].click(); return true; }
      return false;
    }
    if (u.pathname !== "/prodlinkage/goods_prod_mapping_list.phtml") return false;
    if (action === "search") {
      const by = f.elements.namedItem("srch_tp"), text = f.elements.namedItem("srch_txt");
      const all = f.querySelector('input[type=checkbox][name=all_srch_no_term_btn]');
      const search = f.querySelector("input#search");
      const option = by && [...by.options].find(o => o.text.trim() === "연동번호" && o.value === "F");
      if (!option || !text || !all || !search || search.value !== "검색") return false;
      if (!all.checked) all.click();
      by.value = option.value; text.value = item.link.id;
      if (!all.checked) return false;
      search.click(); return true;
    }
    const checks = [...f.querySelectorAll('input[type=checkbox][name="chk[]"]')];
    const c = checks[0], cells = c?.closest("tr")?.cells;
    if (item.link.mall !== "SMALL_00069" || checks.length !== 1 || c.value !== item.link.id || !cells ||
        [2,3,4,8].some((n,i) => cells[n]?.innerText.trim() !== ["도매꾹",item.link.account,item.link.key,item.link.code][i])) return false;
    if (action === "export") {
      if (!c.checked) c.click();
      const buttons = button(document,"EXCEL 저장");
      const scope = f.elements.namedItem("srch_scale");
      if (!c.checked || scope?.value !== "chk" || buttons.length !== 1) return false;
      buttons[0].click(); return true;
    }
    if (action === "download") {
      const reason = document.querySelector('select[name=exl_prvcy_reason_s]');
      const buttons = button(document,"다운로드");
      const option = reason && [...reason.options].find(o => o.text.trim() === "연동상품관리");
      if (!option || buttons.length !== 1 || !c.checked) return false;
      reason.value = option.value;
      reason.dispatchEvent(new Event("change",{bubbles:true}));
      buttons[0].click(); return true;
    }
    return false;
  }
  return {product,mapping};
})();
