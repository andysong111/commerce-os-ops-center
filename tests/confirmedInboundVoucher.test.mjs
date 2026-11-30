import test from "node:test";
import assert from "node:assert/strict";
import { allocateOrderFen } from "../local-agent/mobile-work-center/inbound-schedule.mjs";
import { buildConfirmedInboundVoucher } from "../src/lib/confirmedInboundVoucher.ts";

test("shared freight and original order total are allocated to the last fen reproducibly", () => {
  const weights = [
    { barcode: "A", amount: 11 },
    { barcode: "B", amount: 11 },
    { barcode: "C", amount: 30 },
  ];
  const shares = allocateOrderFen(100, weights);
  assert.equal(
    [...shares.values()].reduce((a, b) => a + b, 0),
    100,
  );
  assert.deepEqual(allocateOrderFen(100, weights.reverse()), shares);
  assert.throws(() => allocateOrderFen(100, [{ barcode: "A", amount: 0 }]));
});
const draftId = "fast-purchase-draft:" + "1".repeat(20);
const scopeHash = "sha256:" + "2".repeat(64);
const physicalHash = "sha256:" + "3".repeat(64);
const physicalRow = (orderNo, barcode, expected, received, i) => ({
  orderNo,
  barcode,
  expected,
  received,
  applicationNo: "APP",
  rowNo: i,
  status: received ? "RECEIVED" : "DISPOSED",
});
const make = () => {
  const rows = [
    physicalRow("o1", "BAA1-1", 10, 15, 1),
    physicalRow("o2", "BAA1-1", 8, 0, 2),
    physicalRow("o3", "BAA1-2", 10, 8, 3),
    physicalRow("o4", "BAA1-3", 4, 0, 4),
  ];
  const lines = rows
    .filter((r) => r.received)
    .map((r, i) => ({
      orderNo: r.orderNo,
      barcode: r.barcode,
      ordered: r.expected,
      received: r.received,
      pricingBasisFen: 10000,
      platform: i ? "TAOBAO" : "1688",
    }));
  const orders = lines.map((r) => ({
    orderNo: r.orderNo,
    pricingBasisFen: 10000,
    nativeOrderAmountFen: 9500,
  }));
  return {
    source: {
      draftId,
      scopeHash,
      currency: "CNY",
      amountUnit: "fen",
      forwarderInvoiceKrw: 4600,
      lines,
      orders,
      excluded: rows
        .filter((r) => !r.received)
        .map((r) => ({ orderNo: r.orderNo, barcodes: [r.barcode] })),
    },
    physical: {
      draftId,
      cycleMonth: "2026-11",
      snapshotHash: physicalHash,
      evidenceHash: scopeHash,
      quantity: 23,
      rows,
    },
    invoice: { amountKrw: 4600, revision: "invoice-1" },
  };
};
const build = ({ source, physical, invoice }) =>
  buildConfirmedInboundVoucher(source, physical, invoice, 230);
test("priced inbound keeps checkout quantity as the unit-cost divisor and credits only physical stock", () => {
  const x = make(),
    v = build(x);
  assert.equal(v.items.length, 2);
  assert.equal(v.quantity, 23);
  assert.equal(
    v.items[0].unitCostKrw,
    Math.round((23184 / 10) * (1 + 4600 / 46184)),
  );
  assert.equal(
    v.items[1].unitCostKrw,
    Math.round((23000 / 10) * (1 + 4600 / 46184)),
  );
  x.physical.rows[0].received = x.source.lines[0].received = 10;
  x.physical.quantity = 18;
  assert.deepEqual(
    build(x).items.map((i) => i.unitCostKrw),
    v.items.map((i) => i.unitCostKrw),
  );
  assert.notEqual(build(x).hash, v.hash);
});
test("canonical proof survives JSONB key reordering and changes when source identity or policy changes", () => {
  const x = make(),
    v = build(x);
  x.source.lines.reverse();
  x.source.orders.reverse();
  x.source.excluded.reverse();
  x.source.lines = x.source.lines.map((row) =>
    Object.fromEntries(Object.entries(row).reverse()),
  );
  assert.equal(build(x).hash, v.hash);
  x.invoice.revision = "invoice-2";
  assert.notEqual(build(x).hash, v.hash);
});
test("rejects missing or duplicate allocations, an increased order amount, stale scope, and missing disposals", () => {
  for (const mutate of [
    (x) => x.source.lines.pop(),
    (x) => x.source.lines.push(x.source.lines[0]),
    (x) => x.source.lines[0].received++,
    (x) => x.source.orders.pop(),
    (x) => x.source.orders[0].pricingBasisFen++,
    (x) => (x.source.orders[0].nativeOrderAmountFen = 11000),
    (x) => x.source.excluded.pop(),
    (x) => x.source.excluded.push(x.source.excluded[0]),
    (x) => (x.source.scopeHash = "stale"),
    (x) => x.invoice.amountKrw++,
    (x) => (x.source.lines[0].pricingBasisFen = -1),
  ]) {
    const x = make();
    mutate(x);
    assert.throws(() => build(x), /INBOUND_VOUCHER_/);
  }
});
