import { createHash } from "node:crypto";
import { planningDraftRate, readPurchasePlanningFx, type PurchasePlanningFx } from "./purchasePlanningFx.ts";
import {
  MAX_RECEIPT_LINES,
  receiptRecord,
} from "./internalChinaReceiptFollowupCore.ts";
import type { physicalReceiptFromObservation } from "./ondolpassPhysicalReceipt.ts";

type Physical = NonNullable<ReturnType<typeof physicalReceiptFromObservation>>;
type ValidLine = {
  orderNo: string;
  barcode: string;
  platform: string;
  ordered: number;
  received: number;
  pricingBasisFen: number;
};
type Invoice = { amountKrw: number; revision: string };
const key = (order: string, barcode: string) => order + "/" + barcode;
const positive = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const sorted = <T extends { orderNo: string; barcode?: string }>(a: T, b: T) =>
  key(a.orderNo, a.barcode ?? "").localeCompare(
    key(b.orderNo, b.barcode ?? ""),
  );
function fail(reason: string): never {
  throw new Error("INBOUND_VOUCHER_" + reason);
}

export function buildConfirmedInboundVoucher(
  raw: unknown,
  physical: Physical,
  invoice: Invoice,
  exchange: PurchasePlanningFx | "legacy-v1",
) {
  const planningFx = readPurchasePlanningFx(exchange);
  if (!planningFx && exchange !== "legacy-v1") fail("SAVED_FX");
  // These two literal values reproduce existing v1 hashes, including locked retries.
  const policy = planningFx ? planningDraftRate(planningFx) : {
    exchangeRateKrwPerCny: 230, paymentFeeMultiplier: 1.008,
  };
  const rate = policy.exchangeRateKrwPerCny;
  const source = receiptRecord(raw);
  if (
    source.draftId !== physical.draftId ||
    source.scopeHash !== physical.evidenceHash ||
    source.currency !== "CNY" ||
    source.amountUnit !== "fen" ||
    !positive(invoice.amountKrw) ||
    !invoice.revision ||
    invoice.amountKrw !== source.forwarderInvoiceKrw ||
    !Number.isFinite(rate) ||
    rate <= 0 ||
    !Array.isArray(source.orders) ||
    !Array.isArray(source.lines) ||
    !Array.isArray(source.excluded)
  )
    fail("SCOPE");
  const active = new Map<string, { ordered: number; received: number }>();
  const disposed = new Set<string>();
  for (const row of physical.rows) {
    const id = key(row.orderNo, row.barcode);
    if (row.status === "DISPOSED" && row.received === 0) {
      disposed.add(id);
      continue;
    }
    if (
      row.status !== "RECEIVED" ||
      !positive(row.received) ||
      !positive(row.expected)
    )
      fail("PHYSICAL");
    const total = active.get(id) ?? { ordered: 0, received: 0 };
    total.ordered += row.expected;
    total.received += row.received;
    active.set(id, total);
  }
  for (const entry of source.excluded.map(receiptRecord)) {
    if (
      typeof entry.orderNo !== "string" ||
      !Array.isArray(entry.barcodes) ||
      !entry.barcodes.length
    )
      fail("DISPOSAL");
    for (const code of entry.barcodes)
      if (!disposed.delete(key(entry.orderNo, code))) fail("DISPOSAL");
  }
  if (disposed.size) fail("DISPOSAL");
  const totals = new Map<string, number>();
  const lines: ValidLine[] = source.lines
    .map((row) => {
      const { orderNo, barcode, platform, ordered, received, pricingBasisFen } =
        receiptRecord(row);
      if (
        typeof orderNo !== "string" ||
        typeof barcode !== "string" ||
        !/^B[A-Z]{1,2}\d+-\d+$/.test(barcode) ||
        (platform !== "1688" && platform !== "TAOBAO") ||
        !positive(pricingBasisFen) ||
        !positive(ordered) ||
        !positive(received)
      )
        fail("LINE");
      const id = key(orderNo, barcode);
      const saved = active.get(id);
      if (!saved || saved.ordered !== ordered || saved.received !== received)
        fail("QUANTITY");
      active.delete(id);
      totals.set(orderNo, (totals.get(orderNo) ?? 0) + pricingBasisFen);
      return { orderNo, barcode, platform, ordered, received, pricingBasisFen };
    })
    .sort(sorted);
  if (active.size || !lines.length) fail("INCOMPLETE");
  const orders = source.orders
    .map((rawOrder) => {
      const { orderNo, pricingBasisFen, nativeOrderAmountFen } =
        receiptRecord(rawOrder);
      if (
        typeof orderNo !== "string" ||
        !positive(pricingBasisFen) ||
        totals.get(orderNo) !== pricingBasisFen ||
        (nativeOrderAmountFen !== null &&
          (!positive(nativeOrderAmountFen) ||
            nativeOrderAmountFen > pricingBasisFen))
      )
        fail("ORDER_TOTAL");
      totals.delete(orderNo);
      return { orderNo, pricingBasisFen, nativeOrderAmountFen };
    })
    .sort(sorted);
  if (totals.size) fail("ORDER_TOTAL");
  const skus = new Map<
    string,
    { barcode: string; ordered: number; received: number; purchaseKrw: number }
  >();
  for (const row of lines) {
    const item = skus.get(row.barcode) ?? {
      barcode: row.barcode,
      ordered: 0,
      received: 0,
      purchaseKrw: 0,
    };
    item.ordered += row.ordered;
    item.received += row.received;
    item.purchaseKrw +=
      (row.pricingBasisFen / 100) *
      rate *
      (row.platform === "1688" ? policy.paymentFeeMultiplier : 1);
    skus.set(row.barcode, item);
  }
  if (skus.size > MAX_RECEIPT_LINES) fail("SIZE");
  const totalKrw = [...skus.values()].reduce(
    (sum, sku) => sum + sku.purchaseKrw,
    0,
  );
  const items = [...skus.values()]
    .sort((a, b) => a.barcode.localeCompare(b.barcode))
    .map((sku) => ({
      barcode: sku.barcode,
      ordered: sku.ordered,
      received: sku.received,
      unitCostKrw: Math.max(
        1,
        Math.round(
          (sku.purchaseKrw / sku.ordered) * (1 + invoice.amountKrw / totalKrw),
        ),
      ),
    }));
  const quantity = items.reduce((sum, sku) => sum + sku.received, 0);
  if (quantity !== physical.quantity || !Number.isSafeInteger(quantity))
    fail("QUANTITY");
  const proof = {
    schema: planningFx ? "confirmed-inbound-pricing-v2" : "confirmed-inbound-pricing-v1",
    ...(planningFx ? { planningFx } : {}),
    draftId: physical.draftId,
    cycleMonth: physical.cycleMonth,
    scopeHash: physical.evidenceHash,
    physicalHash: physical.snapshotHash,
    invoiceKrw: invoice.amountKrw,
    invoiceRevision: invoice.revision,
    rate,
    feeMultiplier1688: policy.paymentFeeMultiplier,
    orders,
    lines,
    items,
    quantity,
  };
  return {
    ...proof,
    hash: createHash("sha256").update(JSON.stringify(proof)).digest("hex"),
  };
}
export type ConfirmedInboundVoucher = ReturnType<
  typeof buildConfirmedInboundVoucher
>;
