import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const fen = (value) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value * 100)
    : 0;
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const read = async (path) =>
  JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
const sorted = (values) => [...values].sort().join("|");
function reject(code, orderNo = "") {
  throw new Error("INBOUND_" + code + (orderNo ? ":" + orderNo : ""));
}

// Integer largest-remainder allocation. The final item subtotals sum to the original order amount.
export function allocateOrderFen(total, weights) {
  if (
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    !weights.length ||
    weights.some((w) => !Number.isSafeInteger(w.amount) || w.amount <= 0)
  )
    reject("ALLOCATION");
  const denominator = weights.reduce((n, w) => n + BigInt(w.amount), 0n);
  const shares = weights
    .map((w) => {
      const n = BigInt(total) * BigInt(w.amount);
      return {
        barcode: w.barcode,
        part: Number(n / denominator),
        remainder: n % denominator,
      };
    })
    .sort((a, b) =>
      a.remainder === b.remainder
        ? a.barcode.localeCompare(b.barcode)
        : a.remainder > b.remainder
          ? -1
          : 1,
    );
  const left = total - shares.reduce((n, s) => n + s.part, 0);
  return new Map(shares.map((s, i) => [s.barcode, s.part + Number(i < left)]));
}
export async function officeInboundSchedule(context, options) {
  const { physical, invoice, reviewHash } = context,
    { draftId } = physical;
  if (
    !/^fast-purchase-draft:[a-f0-9]{20}$/.test(draftId) ||
    !/^[a-f0-9]{64}$/.test(reviewHash)
  )
    reject("REVIEW_REQUIRED");
  const mod = (name) =>
    import(pathToFileURL(join(options.agentRoot, "src", name)).href);
  const [{ checkoutComparison }, { normalize1688OptionName }] =
    await Promise.all([
      mod("payment-export-checkout.mjs"),
      mod("alibaba1688-cart-plan.mjs"),
    ]);
  const suffix = draftId.replace(":", "-"),
    dir = join(options.reviewDir, suffix);
  const [report, audit, unpaid, final] = await Promise.all([
    read(join(dir, reviewHash + ".json")),
    ...[
      "1688-cart-staging-",
      "1688-unpaid-order-",
      "1688-final-payment-verification-",
    ].map((p) => read(join(options.dataDir, p + suffix + ".json"))),
  ]);
  if (
    digest(report) !== reviewHash ||
    report.draftId !== draftId ||
    report.barcodeEvidenceHash !== physical.evidenceHash ||
    (report.checkoutSourceHashes &&
      (report.checkoutSourceHashes.cartAudit !== digest(audit) ||
        report.checkoutSourceHashes.unpaidReceipt !== digest(unpaid))) ||
    final.draftId !== draftId ||
    final.stage !== "FINAL_PAYMENT_VERIFIED" ||
    final.paymentExecuted !== false ||
    final.verifiedOrders?.length !== final.verifiedOrderCount
  )
    reject("CHECKOUT_CHANGED");
  const comparison = checkoutComparison(draftId, audit, unpaid);
  if (!comparison) reject("CHECKOUT_INCOMPLETE");
  const records = new Map(
    report.records.filter((r) => r.inScope).map((r) => [r.orderNo, r]),
  );
  const quotes = new Map(final.verifiedOrders.map((r) => [r.orderId, r]));
  if (
    records.size !== report.records.filter((r) => r.inScope).length ||
    quotes.size !== final.verifiedOrders.length
  )
    reject("DUPLICATE_ORDER");
  const byOrder = Map.groupBy(physical.rows, (r) => r.orderNo);
  if (sorted(byOrder.keys()) !== sorted(records.keys())) reject("REVIEW_SCOPE");
  const orders = [],
    lines = [],
    excluded = [];
  for (const [orderNo, rows] of byOrder) {
    if (rows.every((r) => r.status === "DISPOSED")) {
      excluded.push({
        orderNo,
        barcodes: [...new Set(rows.map((r) => r.barcode))],
      });
      continue;
    }
    if (rows.some((r) => r.status !== "RECEIVED"))
      reject("MIXED_DISPOSAL", orderNo);
    const active = [...Map.groupBy(rows, (r) => r.barcode)].map(
      ([barcode, group]) => ({
        barcode,
        ordered: group.reduce((n, r) => n + r.expected, 0),
        received: group.reduce((n, r) => n + r.received, 0),
      }),
    );
    const record = records.get(orderNo),
      quote = quotes.get(orderNo);
    const shape = sorted(active.map((r) => r.barcode + ":" + r.ordered));
    if (shape !== sorted(record.items.map((r) => r.barcode + ":" + r.quantity)))
      reject("REVIEW_QUANTITY", orderNo);
    const manual = options.taobao?.find((order) => order.orderNo === orderNo);
    let weights = [],
      platform = "1688",
      native = record.nativePaidFen,
      basis;
    if (manual) {
      if (
        manual.platform !== "TAOBAO" ||
        manual.draftId !== draftId ||
        manual.currency !== "CNY" ||
        manual.amountUnit !== "fen" ||
        native ||
        quote ||
        manual.domesticFreightFen !== 0 ||
        shape !== sorted(manual.lines.map((r) => r.barcode + ":" + r.quantity))
      )
        reject("MANUAL_SCOPE", orderNo);
      platform = "TAOBAO";
      native = basis = manual.totalPaidFen;
      weights = manual.lines.map((r) => ({
        barcode: r.barcode,
        amount: r.quantity * r.unitGoodsFen,
      }));
      if (weights.reduce((s, r) => s + r.amount, 0) !== basis)
        reject("MANUAL_TOTAL", orderNo);
    } else {
      if (
        quote &&
        sorted(quote.barcodes) !== sorted(active.map((r) => r.barcode))
      )
        reject("CHECKOUT_SCOPE", orderNo);
      const checkout = fen(quote?.finalTotalCny);
      if (!native && !checkout) reject("ORDER_AMOUNT_REQUIRED", orderNo);
      if (native && record.expectedQty !== record.nativeQty)
        reject("NATIVE_QUANTITY", orderNo);
      basis = Math.max(native ?? 0, checkout);
      if (active.length === 1)
        weights = [{ barcode: active[0].barcode, amount: 1 }];
      else if (
        native === basis &&
        record.nativeCostRows?.length === active.length &&
        shape ===
          sorted(record.nativeCostRows.map((r) => r.barcode + ":" + r.quantity))
      ) {
        weights = record.nativeCostRows.map((r) => ({
          barcode: r.barcode,
          amount: r.goodsFen + r.freightFen + r.serviceFen,
        }));
        if (weights.reduce((s, r) => s + r.amount, 0) !== basis)
          reject("NATIVE_TOTAL", orderNo);
      } else {
        const expectedKeys = comparison.quotes.get(orderNo)?.itemKeys;
        if (!expectedKeys?.length || !quote) reject("CART_REQUIRED", orderNo);
        const bound = expectedKeys.map((k) =>
          comparison.barcodes.quoted.get(k),
        );
        if (
          bound.some((s) => s?.size !== 1) ||
          sorted(bound.map((s) => [...s][0])) !==
            sorted(active.map((r) => r.barcode))
        )
          reject("CART_IDENTITY", orderNo);
        const groups = comparison.groups
          .map((g) =>
            g.lines.map((l) => {
              const owners = comparison.barcodes.cart.get(
                l.offerId + "\0" + normalize1688OptionName(l.optionName),
              );
              return {
                barcode: owners?.size === 1 ? [...owners][0] : "",
                quantity: l.quantity,
                amount: fen(l.lineTotalCny),
              };
            }),
          )
          .filter(
            (group) =>
              shape === sorted(group.map((r) => r.barcode + ":" + r.quantity)),
          );
        if (groups.length !== 1) reject("CART_GROUP", orderNo);
        weights = groups[0];
      }
    }
    const allocated = allocateOrderFen(basis, weights);
    orders.push({
      orderNo,
      pricingBasisFen: basis,
      nativeOrderAmountFen: native ?? null,
    });
    for (const row of active)
      lines.push({
        orderNo,
        platform,
        ...row,
        pricingBasisFen: allocated.get(row.barcode),
      });
  }
  return {
    draftId,
    scopeHash: physical.evidenceHash,
    currency: "CNY",
    amountUnit: "fen",
    forwarderInvoiceKrw: invoice.amountKrw,
    orders,
    lines,
    excluded,
  };
}
