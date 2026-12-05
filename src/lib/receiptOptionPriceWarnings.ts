import type { CorrectionRow } from "./receiptUniverseCorrections";
import type { Outcome } from "./receiptCorrectionExecution";

export function isOptionPriceRefusal(reason: string) {
  return /옵션.{0,20}(추가\s*금액|추가금|가격|금액).{0,45}(허용\s*(구간|범위)|초과|넘|음수|마이너스|이상이어야|불가)/u.test(reason);
}
export type OptionPriceWarnings = Record<string, string[]>;
export function collectOptionPriceWarnings(warnings: OptionPriceWarnings, rows: CorrectionRow[], outcomes: Outcome[]) {
  const byId = new Map(rows.map(r => [r.link.id, r]));
  for (const outcome of outcomes) {
    const row = byId.get(outcome.id);
    if (!row || outcome.result !== "마켓 거절" || row.link.key !== outcome.key ||
        row.link.account !== outcome.account || row.market !== outcome.market) continue;
    const refused = outcome.receipts.some(receipt => receipt.rows.some(r =>
      r.id === outcome.id && r.outcome === "failure" && isOptionPriceRefusal(r.reason ?? "")));
    if (!refused) continue;
    for (const code of row.codes) {
      const markets = warnings[code] ??= [];
      if (!markets.includes(row.market)) markets.push(row.market);
    }
  }
  return warnings;
}
