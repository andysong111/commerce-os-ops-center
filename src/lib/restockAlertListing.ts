import { ownStoreLink, storeProductNumber } from "./restockAlertCore.ts";
import type { ShoplingOptionVariant } from "./shopling/shoplingOptionStatus";

export function selectRestockListing(
  fetched: ShoplingOptionVariant[],
  matching: ShoplingOptionVariant[],
  links: Record<string, unknown>[],
  selectedUrl: string,
  requireSale: boolean,
) {
  const selected = storeProductNumber(selectedUrl);
  const candidates = links.flatMap((link) => {
    const number = String(link.mall_goods_cd);
    if (selectedUrl && number !== selected) return [];
    const source = matching.filter((row) => row.goodsKey === link.goods_key);
    if (source.length !== 1) return [];
    const row = source[0];
    const onSale = row.productSaleStatus === "B" && row.optionStatus === "B";
    if (!row.productName.trim() || (requireSale && !onSale)) return [];
    const options = row.selection
      .filter((option) => !(option.title === "단품" && option.value === "단품"))
      .map((option) => option.value.trim());
    const ambiguousSingle = !options.length &&
      fetched.filter((r) => r.goodsKey === row.goodsKey).length !== 1;
    if (options.some((value) => !value) || ambiguousSingle) return [];
    return [{ number, onSale, name: row.productName.trim(), options }];
  });
  candidates.sort((a, b) => Number(b.onSale) - Number(a.onSale) || Number(a.number) - Number(b.number));
  const best = candidates[0];
  if (!best) throw new Error("CATALOG");
  const conflictingOptions = candidates.some((candidate) =>
    candidate.number === best.number &&
    JSON.stringify(candidate.options) !== JSON.stringify(best.options)
  );
  if (conflictingOptions) throw new Error("CATALOG");
  return { number: best.number, url: ownStoreLink(best.number), name: best.name, options: best.options };
}
