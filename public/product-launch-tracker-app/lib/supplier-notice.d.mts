import type { SupplierRegistry } from "./supplier-identity.mjs";
export type SupplierList = { registry: SupplierRegistry; revision: string | null };
export function loadSupplierList(): Promise<SupplierList>;
export function notifySupplierListChange(): void;
export function checkNewPurchaseLinks(values: unknown[]): Promise<void>;
