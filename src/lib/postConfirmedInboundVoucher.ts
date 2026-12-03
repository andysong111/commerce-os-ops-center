import {
  CHINA_ORDER_EVENT_OPERATION_TYPE,
  buildChinaOrderLedgerSummary,
  normalizeChinaOrderCommitmentEvent,
} from "@/lib/chinaOrderLedger";
import {
  loadInboundProposal,
  lockInboundProposal,
  verifyPostedInbound,
  inboundStore,
  postedId,
  readInboundRecord,
} from "@/lib/confirmedInboundVoucherStore";
import { internalChinaReceiptOrderItemId } from "@/lib/internalChinaReceiptFollowupCore";
import { retryInternalChinaReceiptFollowup } from "@/lib/internalChinaReceiptFollowup";
import { sourcingMetadataFromCommitmentPayload } from "@/lib/sourcingReceiptBridge";
import { claimInboundReceiptMode } from "@/lib/inboundReceiptMode";

import { prepareReceiptStock } from "./receiptStockStore";
import { readInboundLocations } from "@/lib/inboundLocations";

const receiptSource = "ops-center-internal-china-receipt";
export async function postConfirmedInboundVoucher(
  draftId: string,
  hash: string,
  previewOnly = false,
) {
  const plan = await loadInboundProposal(draftId);
  if (!plan || plan.voucher.hash !== hash)
    throw new Error("INBOUND_VOUCHER_CHANGED");
  const { voucher, receiptId, evidence } = plan;
  const parentId = postedId(draftId);
  const db = await inboundStore();
  if (!(await readInboundRecord(parentId))) {
    const history = [];
    for (let offset = 0; ; offset += 500) {
      const result = await db
        .from("commerce_operation_runs")
        .select("source,source_event_id,input_snapshot,started_at")
        .eq("operation_type", CHINA_ORDER_EVENT_OPERATION_TYPE)
        .eq("status", "SUCCEEDED")
        .eq("input_snapshot->>sourceRunId", draftId)
        .order("source_event_id")
        .range(offset, offset + 499);
      if (result.error || !Array.isArray(result.data))
        throw new Error("INBOUND_VOUCHER_STORE");
      history.push(...result.data);
      if (result.data.length < 500) break;
    }
    const ledger = buildChinaOrderLedgerSummary(history);
    const prior = await db
      .from("commerce_operation_runs")
      .select("source_event_id")
      .eq("source", receiptSource)
      .eq("result_snapshot->>draftId", draftId)
      .limit(1);
    if (ledger.invalidEventCount || prior.error)
      throw new Error("INBOUND_VOUCHER_STORE");
    if (
      (prior.data as unknown[])?.length &&
      !(await readInboundRecord(parentId))
    )
      throw new Error("INBOUND_VOUCHER_EXISTING_RECEIPT");
    const scoped = ledger.commitments.filter(
      (row) =>
        row.sourceRunId === draftId && row.sourceSystem === "fast-purchase-mvp",
    );
    const commitments = new Map(scoped.map((row) => [row.barcode, row]));
    if (commitments.size !== scoped.length)
      throw new Error("INBOUND_VOUCHER_COMMITMENT");
    const items = new Map(voucher.items.map((item) => [item.barcode, item]));
    const ordered = new Map<string, number>();
    for (const line of evidence.lines)
      ordered.set(
        line.barcode,
        (ordered.get(line.barcode) ?? 0) + line.quantity,
      );
    const identities = new Map(evidence.lines.map(line=>[line.barcode,line]));
    const locationKeys=[...identities.values()].map(line=>{
      const sourcing=sourcingMetadataFromCommitmentPayload(commitments.get(line.barcode)?.latestPayload);
      if (sourcing?.modelNumber && sourcing.modelNumber!==line.modelNo) throw new Error("INBOUND_VOUCHER_IDENTITY");
      return {barcode:line.barcode,modelNo:line.modelNo,intakeId:sourcing?.intakeId,outboxId:sourcing?.outboxId};
    });
    const locations=await readInboundLocations(locationKeys);
    const now = new Date().toISOString();
    const common = {
      status: "SUCCEEDED",
      actor_type: "OPS_OPERATOR",
      started_at: now,
      finished_at: now,
      updated_at: now,
    };
    const operations = [...ordered].map(([sourceBarcode, orderedQuantity]) => {
      const location=locations.get(sourceBarcode);
      if (!location || !ordered.has(location.barcode)) throw new Error("INBOUND_LOCATION_SCOPE");
      const barcode=location.barcode;
      const commitment = commitments.get(barcode);
      if (
        !commitment ||
        commitment.receivedQuantity > 0 ||
        ["FAILED", "CANCELLED", "RECEIVED"].includes(commitment.status)
      )
        throw new Error("INBOUND_VOUCHER_COMMITMENT:" + barcode);
      const item = items.get(sourceBarcode);
      const identities = evidence.lines.filter(
        (line) => line.barcode === sourceBarcode,
      );
      const identity = identities[0];
      if (
        !identity.modelNo ||
        identities.some(
          (line) =>
            line.modelNo !== identity.modelNo ||
            line.saleOption !== identity.saleOption,
        )
      )
        throw new Error("INBOUND_VOUCHER_IDENTITY:" + barcode);
      const metadata=sourcingMetadataFromCommitmentPayload(commitments.get(sourceBarcode)?.latestPayload);
      const sourcing=metadata ? {...metadata,modelNumber:location.modelNo} : null;
      const receivedNow = item?.received ?? 0;
      const event = normalizeChinaOrderCommitmentEvent({
        sourceSystem: commitment.sourceSystem,
        sourceLineId: commitment.sourceLineId,
        sourceRunId: draftId,
        sourceEventId: "receipt:" + receiptId + ":" + barcode,
        barcode,
        status: item ? "RECEIVED" : "CANCELLED",
        orderedQuantity,
        receivedQuantity: receivedNow,
        cancelledQuantity: item ? undefined : orderedQuantity,
        occurredAt: now,
        note: item ? "온돌패스 실입고 확정" : "온돌패스 폐기 확인",
        payload: {
          receiptId,
          draftId,
          cycleMonth: voucher.cycleMonth,
          receivedNow,
          cumulativeReceived: receivedNow,
          pricingSourceBarcode: sourceBarcode,
          confirmedPhysicalHash: voucher.physicalHash,
          pricingVoucherHash: hash,
          ...(sourcing
            ? {
                sourcingConfirmed: true,
                sourcingIntakeId: sourcing.intakeId,
                sourcingOutboxId: sourcing.outboxId,
                modelNo: sourcing.modelNumber,
              }
            : {}),
          externalOrderExecuted: false,
        },
      });
      const result = item
        ? {
            accepted: true,
            receiptId,
            draftId,
            cycleMonth: voucher.cycleMonth,
            barcode,
            receivedNow,
            cumulativeReceived: receivedNow,
            fullyReceived: true,
            pricingVoucherHash: hash,
            followupVersion: 1,
            seoRotationIntakeVersion: 1,
            receiptLineCount: items.size,
            pricingSourceBarcode: sourceBarcode,
            receiptLocation: location,
            locationModelNo: identity.modelNo,
            sourcing,
            receiptCost: {
              id: "china-receipt:" + receiptId + ":" + barcode,
              receiptId,
              batchId: Number(voucher.cycleMonth.replace("-", "")),
              orderItemId: internalChinaReceiptOrderItemId(draftId, barcode),
              barcode,
              modelNumber: location.modelNo,
              optionName: identity.saleOption,
              quantity: receivedNow,
              unitCostKrw: item.unitCostKrw,
              receivedAt: now,
            },
          }
        : {
            accepted: true,
            actualOrderEvidenceReconciled: true,
            draftId,
            cycleMonth: voucher.cycleMonth,
            barcode,
            disposed: true,
          };
      return {
        ...common,
        operation_type: CHINA_ORDER_EVENT_OPERATION_TYPE,
        source: receiptSource,
        source_event_id:
          "china-order:" +
          encodeURIComponent(event.sourceSystem) +
          ":" +
          encodeURIComponent(event.sourceEventId),
        correlation_id:
          "china-order-line:" +
          encodeURIComponent(event.sourceSystem) +
          ":" +
          encodeURIComponent(event.sourceLineId),
        input_snapshot: event,
        result_snapshot: result,
      };
    });
    if (voucher.items.some((item) => !ordered.has(item.barcode)))
      throw new Error("INBOUND_VOUCHER_SCOPE");
    if (previewOnly) return {quantity:voucher.quantity,items:items.size,receiptId,verified:false,prepared:true,
      relocated:[...locations.values()].filter(row=>row.sourceBarcode!==row.barcode).map(({sourceBarcode,barcode})=>({sourceBarcode,barcode}))};
    const stockOperations = await prepareReceiptStock(operations);
    const postedAt = stockOperations[0]?.started_at ?? now;
    await lockInboundProposal(draftId, hash);
    await claimInboundReceiptMode(draftId, "CONFIRMED_PHYSICAL");
    // One INSERT: a uniqueness conflict rolls back the complete batch. A retry reads the same parent.
    const { error } = await db.from("commerce_operation_runs").insert([
      ...operations,
      ...stockOperations,
      {
        ...common,
        operation_type: "INTERNAL_CHINA_INBOUND_VOUCHER",
        source: "ops-center-inbound-voucher",
        source_event_id: parentId,
        correlation_id: "purchase-run:" + draftId,
        input_snapshot: { draftId, hash },
        result_snapshot: {
          draftId,
          cycleMonth: voucher.cycleMonth,
          hash,
          receiptId,
          quantity: voucher.quantity,
          ordered: [...ordered.values()].reduce((a, b) => a + b, 0),
          items: items.size,
          invoiceKrw: voucher.invoiceKrw,
          postedAt,
        },
      },
    ]);
    if (error && !(await readInboundRecord(parentId)))
      throw new Error("INBOUND_VOUCHER_WRITE");
  }
  const posted = await readInboundRecord(parentId);
  if (posted?.hash !== hash || posted.receiptId !== receiptId)
    throw new Error("INBOUND_VOUCHER_CHANGED");
  if (previewOnly) return {quantity:voucher.quantity,items:voucher.items.length,receiptId,verified:Boolean(posted.fingerprint),prepared:true};
  const followup = await retryInternalChinaReceiptFollowup(receiptId);
  if (followup.state === "VERIFIED" && followup.fingerprint) await verifyPostedInbound(draftId, hash, followup.fingerprint);
  else throw new Error("INBOUND_VOUCHER_READBACK");
  return {
    quantity: voucher.quantity,
    receiptId,
    verified: followup.state === "VERIFIED",
  };
}
