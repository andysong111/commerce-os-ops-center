export const DOMEGGOOK_RENEWAL_TITLE: string;
export function verifiedStockItems(receipt: unknown): string[] | null;
export function dailyStockLabel(runs: ReadonlyArray<{
  accountId: string;
  mode: string;
  verifiedStockItemNos: string[] | null;
}>): string;
