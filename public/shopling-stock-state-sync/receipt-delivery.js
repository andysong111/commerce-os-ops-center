// The worker stores only the original receipt. Delivery can never start a Shopling operation.
function inboundReceiptEnvelope(result) {
  const parents = result?.job?.stockStateCoalescedJobsHf87;
  const parent = Array.isArray(parents) && parents.length === 1 ? parents[0] : null;
  if (parent?.inboundAutoOnSale !== true || parent.desiredStatus !== "ON_SALE" ||
      !/^fast-purchase-draft:[a-f0-9]{20}$/.test(parent.receiptDraftId) ||
      typeof parent.jobId !== "string" || !parent.jobId.startsWith("receipt-onsale:") ||
      !parent.stockBatchPlan || !parent.receiptOrigin || result.outcome !== "SUCCEEDED" ||
      result.evidence?.code !== "SHOPLING_HF102_MARKET_PLAN_ACCEPTED" ||
      result.evidence?.stockPlanComplete !== true || !result.evidence?.stockStateGroupReceipts?.length) return null;
  const { jobId, barcode, receiptDraftId: draftId, receiptOrigin: origin } = parent;
  const body = { jobId, barcode, draftId, action: "finish", receiptDelivery: true,
    outcome: result.outcome, finishedAt: result.finishedAt, message: result.message,
    evidence: { ...result.evidence, coalescedTransmission: false,
      coalescedJobIds: [jobId], sharedA21OwnerJobId: result.jobId } };
  return { key: "inboundReceipt:" + origin + "/" + draftId + "/" + jobId, body };
}
