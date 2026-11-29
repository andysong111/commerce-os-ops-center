export type SupplierRule = {
  id: string;
  kind: "offer" | "shop" | "name";
  key: string;
  label: string;
  reason: string;
  note: string;
  createdAt: string;
  releasedAt: string | null;
};
export type SupplierLink = { offerId: string; shop: string; name: string; confirmedAt: string; source?: "detail-seller-card" };
export type SupplierRegistry = { rules: SupplierRule[]; links: SupplierLink[] };
export type SupplierDecision = {
  status: "other" | "blocked" | "needs-offer" | "name" | "unknown" | "clear";
  message: string;
};
export function expand1688ProductNumber(value: unknown): string;
export function supplierIdentity(value: unknown): { kind: "other" | "unresolved" | "offer" | "shop"; key: string };
export function supplierNameKey(value: unknown): string;
export function decideSupplier(registry: SupplierRegistry, input: unknown, name?: string): SupplierDecision;
