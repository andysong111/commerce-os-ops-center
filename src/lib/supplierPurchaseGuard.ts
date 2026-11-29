import { decideSupplier, supplierIdentity, type SupplierRegistry } from "../../public/product-launch-tracker-app/lib/supplier-identity.mjs";
import { readChinaLinkUsage, readChinaPurchaseLink } from "../../public/product-launch-tracker-app/lib/china-product-links.mjs";
import { readSupplierRegistry, SupplierPolicyError } from "./supplierPurchaseRegistry.ts";

export function assertSupplierAllowed(registry: SupplierRegistry, value: unknown) {
  const decision = decideSupplier(registry, value);
  if (decision.status === "blocked" || decision.status === "needs-offer") {
    throw new SupplierPolicyError(`${decision.message} · 발주 링크를 교체하세요.`, 422);
  }
}

export async function assertPurchaseLinksAllowed(values: unknown[]) {
  const links = [...new Set(values)].filter((value) => supplierIdentity(value).kind !== "other");
  if (!links.length) return;
  const { registry } = await readSupplierRegistry();
  for (const link of links) assertSupplierAllowed(registry, link);
}

function purchaseLinks(item: unknown) {
  return [readChinaPurchaseLink(item), ...readChinaLinkUsage(item).purchaseAlternates];
}

// A title edit can preserve old blocked links. A newly selected purchase slot is always checked.
export async function assertChangedLaunchLinks(before: unknown, after: unknown) {
  const rows = (input: unknown): Record<string, unknown>[] =>
    Array.isArray(input) ? input.filter((item) => item && typeof item === "object") : [];
  const previous = new Map(rows(before).map((item) => [item.id, purchaseLinks(item)]));
  const changed = rows(after).flatMap((item) => {
    const links = purchaseLinks(item);
    const prior = previous.get(item.id);
    return links.filter((link, index) => link !== prior?.[index]);
  });
  await assertPurchaseLinksAllowed(changed);
}

export async function preparePurchaseMetadataLinks(links: string[], oldCandidates: string[]) {
  if (![...links, ...oldCandidates].some((value) => supplierIdentity(value).kind !== "other")) return () => true;
  const { registry } = await readSupplierRegistry();
  for (const link of links) assertSupplierAllowed(registry, link);
  return (value: string) => {
    const { status } = decideSupplier(registry, value);
    return status !== "blocked" && status !== "needs-offer";
  };
}
