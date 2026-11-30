import type { InternalChinaOndolpassReceiptObservation } from "./internalChinaOndolpassReceiptObservationCore.ts";

export function physicalReceiptFromObservation(observation: InternalChinaOndolpassReceiptObservation) {
  const seen = new Set<string>();
  let quantity = 0;
  let disposed = 0;
  let quantityDifferences = 0;
  if (!observation.rows.length || observation.rowCount !== observation.rows.length) return null;
  const rows = [];
  for (const row of observation.rows) {
    const key = row.applicationNo + "/" + row.rowNo;
    if (seen.has(key) || !row.barcode || !Number.isSafeInteger(row.displayedQuantity) ||
        row.displayedQuantity < 1 || (row.status !== "RECEIVED" && row.status !== "DISPOSED")) return null;
    seen.add(key);
    if (row.status === "RECEIVED" && !row.orderNoMatches) return null;
    const received = row.status === "DISPOSED" ? 0 : row.displayedQuantity;
    if (!received) disposed++;
    if (received && received !== row.expectedQuantity) quantityDifferences++;
    quantity += received;
    rows.push({ applicationNo: row.applicationNo, rowNo: row.rowNo, barcode: row.barcode,
      orderNo: row.orderNo, expected: row.expectedQuantity, received, status: row.status });
  }
  return { schema: "ondolpass-physical-receipt-v1", draftId: observation.draftId, cycleMonth: observation.cycleMonth,
    evidenceHash: observation.evidenceHash, snapshotHash: observation.snapshotHash, quantity, disposed, quantityDifferences, rows };
}
