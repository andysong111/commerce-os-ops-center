// Compare money only within one identified order or a documented payment group.
// Neither stock quantities nor the distribution of a shared charge is a cash movement.
const dayMs = 86_400_000;
const supportedTypes = new Set(["payment", "fee", "refund", "feeRefund"]);

function checkEntries(native, entries, ranges) {
  const payments = entries.filter((e) => e.type === "payment");
  if (payments.length !== 1 || entries.some((e) => e.status !== "성공" || !supportedTypes.has(e.type)))
    return false;
  const [pay] = payments;
  const distance = Math.abs(Date.parse(native.paidDay) - Date.parse(pay.day));
  return distance <= dayMs && entries.every((e) => e.account === pay.account) &&
    ranges.some((r) => r.account === pay.account && r.from <= native.paidDay && native.paidDay <= r.through &&
      entries.every((e) => r.from <= e.day && e.day <= r.through));
}

export function compareOrderCash({ native, match, entries, ranges, walletRows, grouped, active, closed = false }) {
  const listed = native?.listed;
  const held = (reason) => ({ status: "REVIEW", reason, orderFen: listed ?? null });
  if (!native) return held("NO_PURCHASE_ORDER");
  if (!active || !(listed > 0)) return held("PURCHASE_STATUS");
  if (match === "UNLINKED") return held("NO_PAYMENT_LINK");
  if (!checkEntries(native, entries, ranges)) return held("PAYMENT_SCOPE");
  const pay = entries.find((e) => e.type === "payment");
  if (!pay.debit) return held("PAYMENT_SCOPE");
  const source = walletRows.find((e) => e.id === pay.id && e.account === pay.account &&
    e.type === "payment" && e.confirmed && e.orderCurrency === "CNY");
  const principal = source?.orderMinor ?? pay.orderFen;
  if (source && pay.orderFen != null && pay.orderFen !== source.orderMinor) return held("SOURCE_CONFLICT");
  // DETAIL_CROSS_CHECK has already matched the checkout total in USD (including its fee)
  // to the independent debit + fee. A USD refund must never be read as a CNY refund.
  const comparedInUsd = match === "DETAIL_CROSS_CHECK" && pay.currency === "USD";
  if (principal == null && !comparedInUsd) return held("MISSING_COMPARABLE_AMOUNT");
  const expected = grouped?.totalFen ?? listed;
  if (principal != null && principal !== expected)
    return { ...held("AMOUNT_DIFFERENCE"), expectedFen: expected, actualFen: principal, differenceFen: principal - expected };
  const refunds = entries.filter((e) => e.type === "refund");
  const credits = refunds.map(e => e.orderFen ?? walletRows.find(w => w.id === e.id && w.account === e.account &&
    w.type === "refund" && w.confirmed && w.orderCurrency === "CNY")?.orderMinor);
  const creditFen = credits.reduce((sum, n) => sum + (n ?? 0), 0);
  const uncertainCredit = grouped?.ambiguousRefund || credits.some(n => !Number.isSafeInteger(n) || n <= 0) ||
    creditFen > expected || (closed && creditFen !== expected);
  const refundState = uncertainCredit ? "CHECK_CREDIT" : native.pendingRefunds.length ? "REQUESTED" :
    native.afterSale && !refunds.length ? "CHECK_CREDIT" : refunds.length ? "CREDITED" : "NONE";
  return { status: "MATCHED", orderFen: listed, refundState,
    comparisonCurrency: comparedInUsd && principal == null ? "USD" : "CNY",
    transactionId: pay.id, ...(grouped && { groupRef: grouped.ref, groupTotalFen: expected, groupSize: grouped.size }) };
}

// A shared native payment reference is required. Equal amounts on the same day do not
// identify a bundle. Include out-of-draft orders when validating the complete group.
export function findPaymentGroups(orders, bank, linkedRefs, paidStates) {
  const groups = new Map();
  const byOrder = new Map();
  for (const order of orders.values()) {
    if (!order.paymentRef) continue;
    const group = groups.get(order.paymentRef) ?? [];
    group.push(order);
    groups.set(order.paymentRef, group);
  }
  for (const [ref, group] of groups) {
    if (linkedRefs.has(ref) || group.some((o) => !(o.listed > 0) || !paidStates.has(o.status) || linkedRefs.has(o.id) ||
      bank.some((e) => e.type === "payment" && e.merchant === o.id))) continue;
    const payments = bank.filter((e) => e.type === "payment" && (e.id === ref || e.merchant === ref));
    if (payments.length !== 1) continue;
    const [pay] = payments;
    if (orders.has(pay.merchant) || linkedRefs.has(pay.merchant) ||
        (pay.id !== pay.merchant && groups.has(pay.id) && groups.has(pay.merchant))) continue;
    const entries = bank.filter((e) => e.account === pay.account && e.merchant === pay.merchant);
    if (!pay.merchant || entries.filter((e) => e.type === "payment").length !== 1) continue;
    const totalFen = group.reduce((sum, order) => sum + order.listed, 0);
    if (!Number.isSafeInteger(totalFen) || group.some((o) => !o.paidDay ||
      Math.abs(Date.parse(o.paidDay) - Date.parse(pay.day)) > dayMs)) continue;
    // A refund on a multi-order payment needs its own order reference.
    const ambiguousRefund = group.length > 1 && entries.some((e) => e.type === "refund");
    for (const order of group) byOrder.set(order.id, { ref, totalFen, size: group.length, entries, ambiguousRefund });
  }
  return byOrder;
}
