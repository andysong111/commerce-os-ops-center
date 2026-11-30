import {
  loadInboundProposal,
  postedId,
  readInboundRecord,
} from "@/lib/confirmedInboundVoucherStore";
import {
  receiptFollowupBundle,
  receiptRecord,
} from "@/lib/internalChinaReceiptFollowupCore";
import type { MonthlyCost } from "@/lib/monthlyPriceCore";

export async function pricingVoucherCosts(
  draftId: string,
  rows: Record<string, unknown>[],
): Promise<MonthlyCost[]> {
  const proposal = await loadInboundProposal(draftId);
  const posted = await readInboundRecord(postedId(draftId));
  if (
    !proposal ||
    posted?.hash !== proposal.voucher.hash ||
    !posted.fingerprint || posted.fxCorrectionPending || posted.receiptId !== proposal.receiptId
  )
    throw new Error("INBOUND_VOUCHER_CHANGED");
  const { voucher, receiptId } = proposal;
  const bundle = receiptFollowupBundle(receiptId, rows);
  const captured = new Map(bundle.lines.map((line) => [line.barcode, line]));
  if (
    rows.length !== voucher.items.length ||
    rows.some(
      (row) =>
        receiptRecord(row.result_snapshot).pricingVoucherHash !== voucher.hash,
    )
  )
    throw new Error("INBOUND_VOUCHER_INCOMPLETE");
  const targets=new Map(rows.map(row=>{
    const result=receiptRecord(row.result_snapshot);
    return [String(result.pricingSourceBarcode||result.barcode),String(result.barcode)];
  }));
  return voucher.items.map((item) => {
    const barcode=targets.get(item.barcode);
    if (!barcode) throw new Error("INBOUND_VOUCHER_CHANGED");
    const line = captured.get(barcode);
    if (
      !line?.captured ||
      line.quantity !== item.received ||
      line.captured.unitCostKrw !== item.unitCostKrw
    )
      throw new Error("INBOUND_VOUCHER_CHANGED");
    return {
      barcode,
      unitCostKrw: item.unitCostKrw,
      quantity: item.received,
      draftId,
      cycleMonth: voucher.cycleMonth,
      closedAt: line.receivedAt,
      receiptIds: [receiptId],
      provenance: "CONFIRMED_PHYSICAL_AND_ORDER_COST",
    };
  });
}
