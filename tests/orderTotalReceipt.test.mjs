import assert from "node:assert/strict";
import test from "node:test";
import { checkedOrderReview } from "../src/lib/purchaseOrderReview.ts";
import { physicalReceiptFromObservation } from "../src/lib/ondolpassPhysicalReceipt.ts";
import { compareOrderCash, findPaymentGroups } from "../local-agent/src/payment-order-totals.mjs";

const day = "2026-01-04";
const native = { id: "100", listed: 32525, status: "paid", pendingRefunds: [], paidDay: day };
const pay = { id: "456789", merchant: "123456", account: "account", type: "payment", status: "성공", currency: "KRW", debit: 54000, day, orderFen: 32525 };
const inputs = { native, match: "ORDER_NUMBER", entries: [pay], ranges: [{ account: "account", from: day, through: day }], walletRows: [], active: true };
test("discounted order including shared freight clears cash separately from item costs", () => {
  assert.equal(32650 - 1625 + 1500, native.listed);
  assert.equal(compareOrderCash(inputs).status, "MATCHED");
  assert.equal(compareOrderCash({ ...inputs, entries: [{...pay, orderFen: 32524}] }).differenceFen, -1);
  assert.equal(compareOrderCash({ ...inputs, entries: [{...pay, orderFen: null}] }).status, "REVIEW");
  assert.equal(compareOrderCash({ ...inputs, ranges: [] }).status, "REVIEW");
  assert.equal(compareOrderCash({ ...inputs, native: {...native, pendingRefunds: [{}]} }).refundState, "REQUESTED");
  assert.equal(compareOrderCash({ ...inputs, closed: true }).refundState, "CHECK_CREDIT");
});
test("only a documented shared reference establishes a group and all members count", () => {
  const orders = new Map([["a", {...native,id:"a",listed:100,paymentRef:pay.id}], ["b",{...native,id:"b",listed:32425,paymentRef:pay.id}]]);
  const groups = bank => findPaymentGroups(orders, bank, new Map(), new Set(["paid"]));
  const grouped = groups([pay]).get("a");
  assert.equal(grouped.size, 2);
  assert.equal(compareOrderCash({...inputs, native: orders.get("a"), grouped}).status, "MATCHED");
  assert.equal(groups([pay,{...pay,id:"x"}]).size, 0);
  assert.equal(groups([{...pay,id:"x",merchant:"y"}]).size, 0);
  const refund = { ...pay, type: "refund", orderFen: 50 };
  assert.equal(compareOrderCash({...inputs, native: orders.get("a"), grouped: groups([pay,refund]).get("a"),
    entries:[pay,refund]}).refundState, "CHECK_CREDIT");
});
test("report scope must contain every selected order exactly once", () => {
  const row = { orderNo:"b", matched:true, nativeCost:false, refundCheck:false };
  const input = { sourceHash:"a".repeat(64), rows:[row,{...row,orderNo:"a"}] };
  assert.equal(checkedOrderReview(input,["a","b","b"]).rows[0].orderNo,"a");
  for (const rows of [[row], [row,row], [row,{...row,orderNo:"z"}], [row,{...row,orderNo:"a",matched:"yes"}]]) {
    assert.throws(() => checkedOrderReview({...input,rows},["a","b"]), /SCOPE/);
  }
});
test("physical receipt uses actual quantities including overage, never credits disposals", () => {
  const row = { applicationNo:"1", rowNo:1, orderNo:"o", barcode:"b", status:"RECEIVED", expectedQuantity:8,
    displayedQuantity:10, orderNoMatches:true };
  const decide = rows => physicalReceiptFromObservation({rows,rowCount:rows.length});
  const result = decide([row,{...row,rowNo:2,status:"DISPOSED"}]);
  assert.equal(result.quantity,10);
  assert.equal(result.quantityDifferences,1);
  assert.equal(result.disposed,1);
  for (const rows of [[row,row], [{...row,status:"PENDING"}], [{...row,orderNoMatches:false}], []]) {
    assert.equal(decide(rows),null);
  }
});
