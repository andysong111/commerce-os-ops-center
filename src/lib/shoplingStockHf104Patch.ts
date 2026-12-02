const legacySelector = `  function selectMallSpecificPriceSource() {
    const radios = [...document.querySelectorAll('input[type="radio"]')];
    const candidate = radios.find((radio) => adjacentText(radio).includes("쇼핑몰별판매가"));
    return setControl(candidate, true);
  }`;

// This code runs inside each packaged Shopling list script, in its own frame.
const stockSelector = String.raw`  function selectMallSpecificPriceSource() {
    const matchesLabel = (text) => /^쇼핑몰별판매가(?:$|\()/.test(normalize(text).replace(/\s/g, ""));
    const selects = [...document.querySelectorAll('select[name="tsmt_sale_price_tp"]')].filter(visible);
    const radios = [...document.querySelectorAll('input[type="radio"]')].filter((radio) => visible(radio)
      && (matchesLabel(radio.nextSibling?.textContent)
        || [...(radio.labels || [])].some((label) => matchesLabel(label.textContent))));
    if (selects.length + radios.length !== 1) return false;

    if (selects.length) {
      const select = selects[0];
      if (select.matches(":disabled") || select.multiple) return false;
      const matches = [...select.options].filter((option) => matchesLabel(option.textContent));
      if (matches.length !== 1) return false;
      const option = matches[0];
      if (option.value !== "E" || option.matches(":disabled") || option.hidden) return false;
      if (!option.selected) {
        select.selectedIndex = option.index;
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return select.isConnected && select.selectedOptions[0] === option && select.value === "E";
    }

    const radio = radios[0];
    if (radio.matches(":disabled") || !["J", "E"].includes(radio.value)) return false;
    if (!radio.checked) radio.click();
    return radio.isConnected && radio.checked;
  }`;

export function patchStockPriceSource(source: string) {
  const normalized = source.replaceAll("\r\n", "\n");
  if (normalized.split(legacySelector).length !== 2) {
    throw new Error("HF104_STOCK_PRICE_SOURCE_CHECKPOINT_MISMATCH");
  }
  return normalized.replace(legacySelector, stockSelector).replaceAll(
    "쇼핑몰별판매가 버튼을 찾지 못했습니다.",
    "A21 목록에서 쇼핑몰별 판매가 항목을 하나로 확인하고 선택할 수 없어 검색 전에 중단했습니다.",
  );
}
