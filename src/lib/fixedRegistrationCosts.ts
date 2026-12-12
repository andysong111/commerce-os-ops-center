import { formatDispatchParts, parseDispatchParts } from "./optionFulfillment";
import { readFixedSellingCosts } from "./fixedSellingCostStore";
import { loadProductPlanningSnapshot } from "./productDecisionLiveRefresh";
import type { RegistrationUnitCost } from "./productLaunchTrackerShopling";

export function fixedCostProductScope(item: Record<string, unknown>) {
  const options: Record<string, unknown>[] = Array.isArray(item.orderOptions) ? item.orderOptions : [];
  const codeOf = (option: Record<string, unknown>) => String((options.length === 1 && item.barcode) || option.barcode || "").trim().toUpperCase();
  const ownCodes = new Set(options.map(codeOf).filter(Boolean));
  const parts = options.flatMap(option => option.dispatchParts == null ? [] : parseDispatchParts(formatDispatchParts(option.dispatchParts)));
  const codes = [...new Set([...ownCodes, ...parts.map(part => part.barcode)])];
  return { options, codeOf, ownCodes, codes };
}

export async function loadFixedRegistrationCosts(item: Record<string, unknown>, previousKeys: string[],
  receipts?: ReadonlyMap<string, RegistrationUnitCost>) {
  const { options, codeOf, ownCodes, codes } = fixedCostProductScope(item);
  const rules = await readFixedSellingCosts(codes);
  const costs = new Map<string, RegistrationUnitCost>();
  let planning: Awaited<ReturnType<typeof loadProductPlanningSnapshot>> | undefined;
  for (const rule of rules) {
    const code = rule.barcode;
    if (!ownCodes.has(code)) {
      costs.set(code, {unitCostKrw:rule.unit_cost_krw,unitsPerOrder:1});
      continue;
    }
    let units = receipts?.get(code)?.unitsPerOrder;
    if (!units) {
      const explicit = options.filter(o => codeOf(o) === code && o.unitsPerOrder != null).map(o => Number(o.unitsPerOrder));
      if (!explicit.length) {
        planning ??= await loadProductPlanningSnapshot();
        const listings = planning.products.filter(p => p.barcode === code && p.skuActive !== false)
          .flatMap(p => p.listings ?? []).filter(l => l.active !== false);
        const matched = listings.filter(l => previousKeys.includes(String(l.goodsKey)));
        explicit.push(...(matched.length ? matched : listings).map(l => Number(l.unitsPerOrder)));
      }
      // A newly launched single piece may have no historical Shopling listing yet.
      if (!explicit.length && !previousKeys.length && options.filter(o => codeOf(o) === code)
        .every(o => /^(?:단품|낱개|1개|1개입)$/.test(String(o.saleOption ?? "").trim()))) explicit.push(1);
      const distinct = new Set(explicit);
      if (distinct.size !== 1) throw new Error(code + "의 개당 판매원가를 적용할 상품 한 건당 판매 수량을 확인해 주세요.");
      units = explicit[0];
    }
    if (!Number.isSafeInteger(units) || units < 1) throw new Error(code + "의 상품 한 건당 판매 수량을 확인해 주세요.");
    costs.set(code, { unitCostKrw: rule.unit_cost_krw, unitsPerOrder: units });
  }
  return costs;
}
