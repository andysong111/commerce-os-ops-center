// A21's default exact match silently searches only the first comma-separated key.
// This code runs in the same content script as the list assignment and popup guards.
const multiSearch = String.raw`
  function multiQueryHf108(input, keys, prepare = false) {
    if (keys.length === 1) return true;
    const form = input?.form;
    if (!form?.isConnected || form.elements.namedItem("srch_txt") !== input || input.matches(":disabled")) return false;
    const compact = node => normalize(node?.textContent).replace(/\s/g, "");
    const kind = form.elements.namedItem("srch_tp");
    const mode = form.elements.namedItem("srch_match");
    if (!(kind instanceof HTMLSelectElement) || !(mode instanceof HTMLSelectElement)
        || [kind, mode].some(control => control.multiple || control.matches(":disabled") || !visible(control))
        || compact(kind.selectedOptions[0]) !== "샵플링상품코드") return false;
    const options = [...mode.options].filter(o => compact(o) === "OR검색" || o.value === "or");
    const option = options[0];
    if (options.length !== 1 || compact(option) !== "OR검색" || option.value !== "or"
        || option.hidden || option.matches(":disabled")) return false;
    if (prepare && !option.selected) {
      mode.selectedIndex = option.index;
      mode.dispatchEvent(new Event("input", { bubbles: true }));
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return mode.isConnected && input.isConnected && mode.form === form && input.form === form
      && mode.selectedOptions[0] === option && mode.value === "or"
      && (prepare || normalize(input.value).replace(/\s*,\s*/g, ",") === keys.join(","));
  }

  function multiRowsHf108(target) {
    // Product names, prices and marketplace IDs can also contain a requested number.
    const columns = new Map(), seen = new Set(), ids = new Set(), matched = [];
    const invalid = { matched: [], seen: new Set(), target, invalid: true };
    for (const checkbox of document.querySelectorAll('input[type="checkbox"][name="prod_join_chk[]"]')) {
      const row = checkbox.closest("tr"), table = row?.closest("table");
      if (!table || checkbox.matches(":disabled") || !/^\d+$/.test(checkbox.value) || ids.has(checkbox.value)) return invalid;
      if (!columns.has(table)) {
        const header = [...table.rows].find(r => {
          const cells = [...r.cells].map(c => normalize(c.innerText).replace(/\s/g, ""));
          return cells.some(t => t.includes("쇼핑몰명")) && cells.some(t => t.includes("샵플링상품코드"));
        });
        if (!header) return invalid;
        const cols = [...header.cells].filter(c => normalize(c.innerText).replace(/\s/g, "").includes("샵플링상품코드"));
        if (cols.length !== 1) return invalid;
        columns.set(table, cols[0].cellIndex);
      }
      const key = normalize(row.cells[columns.get(table)]?.querySelector("a")?.textContent);
      if (!target.has(key)) return invalid;
      ids.add(checkbox.value);
      seen.add(key);
      matched.push({ row, checkbox, keys: [key] });
    }
    return { matched, seen, target };
  }
`;

export function patchStockMultiSearch(source: string) {
  let js = source.replaceAll("\r\n", "\n");
  function replaceOnce(before: string, after: string) {
    if (js.split(before).length !== 2) throw new Error("HF108_SOURCE_MISMATCH " + before);
    js = js.replace(before, () => after);
  }
  const finder = "  function findResultRows(goodsKeys) {";
  replaceOnce(finder, multiSearch + "\n" + finder);
  const target = "const target = new Set(goodsKeys.map(String));";
  replaceOnce(target, target + "\n    if (goodsKeys.length > 1) return multiRowsHf108(target);");
  const code = '"A21_OR_SEARCH_REQUIRED_HF108"';
  const message = '"여러 상품번호의 OR검색 설정 또는 검색어가 일치하지 않아 전송 전에 중단했습니다. A21 검색항목과 OR검색을 확인해 주세요."';
  const failure = 'return fail(assignment.jobId, ' + code + ', ' + message + ');';
  const reject = 'return { ok: false, accepted: false, prepared: false, code: ' + code + ', message: ' + message + ' };';
  if (js.includes("function prepareListAssignmentHf76(")) {
    const mark = "markWorker({ ...assignment, goodsKeys });";
    replaceOnce(mark, "if (!multiQueryHf108(input, goodsKeys, true)) " + reject + "\n      " + mark);
    const ownership = "const ownership = verifyListAssignmentOwnershipHf75({ ...assignment, goodsKeys });";
    replaceOnce(ownership, 'if ((!postSearch || assignment.stage === "SEARCH_SUBMITTED") && !multiQueryHf108(findSearchInput(), goodsKeys)) '
      + reject + "\n    " + ownership);
  } else {
    const entry = js.includes('input.value = "";') ? 'input.value = "";' : 'input.value = assignment.goodsKeys.join(",");';
    replaceOnce(entry, "if (!multiQueryHf108(input, assignment.goodsKeys, true)) " + failure + "\n    " + entry);
  }
  const submit = "if (!clickSearchNear(input))";
  replaceOnce(submit, "if (!multiQueryHf108(input, assignment.goodsKeys)) " + failure + "\n    " + submit);
  const rows = "const { matched, seen, target } = findResultRows(assignment.goodsKeys);";
  replaceOnce(rows, 'if (!multiQueryHf108(findSearchInput(), assignment.goodsKeys)) ' + failure
    + '\n    const { matched, seen, target, invalid } = findResultRows(assignment.goodsKeys);'
    + '\n    if (invalid) return fail(assignment.jobId, "A21_RESULT_SCOPE_INVALID_HF108", "상품코드 열 또는 마켓 행을 요청 목록과 대조하지 못해 전송하지 않았습니다.");');
  // A partial list must never be treated as proof that the missing products were deleted.
  replaceOnce("if (missing.length && !singleStockBatch)", "if (missing.length)");
  return js;
}
