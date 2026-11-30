import { loadInternalChinaFreightBarcodeCompletion, loadInternalChinaFreightBarcodeReceiptEvidence } from "@/lib/internalChinaFreightBarcodeCompletion";
import { loadStoredInternalChinaForwarderClose } from "@/lib/internalChinaForwarderStoredClose";
import { INTERNAL_CHINA_PURCHASE_PREP_OPERATION_TYPE } from "@/lib/internalChinaMonthlyPurchaseSummary";
import { create1688ImportedPaymentEvidence, create1688PaymentEvidence, create1688SettledPaymentEvidence, INTERNAL_CHINA_PAYMENT_SOURCE_PREFIX, read1688PaymentEvidence } from "@/lib/internalChinaPaymentEvidence";
import { resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadChinaOrderLedger } from "@/lib/chinaOrderLedger";
import { readOrderReview, recordOrderReview } from "@/lib/purchaseOrderReviewStore";

export const runtime = "nodejs";

async function readStoredPayment(admin: NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>, draftId: string) {
  const sourceEventId = INTERNAL_CHINA_PAYMENT_SOURCE_PREFIX + draftId;
  const result = await admin.from("commerce_operation_runs").select("result_snapshot")
    .eq("source_event_id", sourceEventId).maybeSingle();
  if (result.error) throw new Error("PAYMENT_READBACK_FAILED");
  const row = result.data as { result_snapshot?: Record<string, unknown> } | null;
  if (row === null) return null;
  if (!row?.result_snapshot) throw new Error("PAYMENT_READBACK_FAILED");
  return read1688PaymentEvidence(row.result_snapshot, sourceEventId);
}

export async function GET(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });
  const draftId = new URL(request.url).searchParams.get("draftId") ?? "";
  const headers = { "cache-control": "no-store" };
  if (!/^fast-purchase-draft:[a-f0-9]{20}$/.test(draftId)) {
    return Response.json({ ok: false, message: "발주차시 번호를 확인해 주세요." }, { status: 400, headers });
  }
  try {
    const completion = await loadInternalChinaFreightBarcodeCompletion(draftId);
    if (!completion) {
      return Response.json({ ok: false, message: "이 차시의 바코드 출력 완료 내역이 필요합니다." }, { status: 409, headers });
    }
    const evidence = await loadInternalChinaFreightBarcodeReceiptEvidence(completion);
    const expectedRows = evidence.lines.map(({ orderNo, barcode, quantity }) => ({ orderNo, barcode, quantity }));
    const context = { draftId, evidenceHash: evidence.evidenceHash, expectedRows };
    if (new URL(request.url).searchParams.get("include") === "order-review") {
      const previous = await readOrderReview(evidence);
      return Response.json({ ok: true, context: { ...context, supportsOrderReview: true,
        previousReviewHash: previous?.sourceHash ?? null } }, { headers });
    }
    if (new URL(request.url).searchParams.get("include") === "settlement") {
      const admin = await createSupabaseAdminClient();
      if (!admin) throw new Error("PAYMENT_STORE_UNAVAILABLE");
      const recordedPayment = await readStoredPayment(admin, draftId);
      return Response.json({ ok: true, context: { ...context, recordedPayment, supportsPendingRefunds: true } }, { headers });
    }
    return Response.json({ ok: true, context }, { headers });
  } catch {
    return Response.json({ ok: false, message: "바코드 원본을 다시 조회해 주세요." }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });

  try {
    const body = await request.json();
    const draftId = String(body?.draftId ?? "");
    const completion = await loadInternalChinaFreightBarcodeCompletion(draftId);
    if (!completion || completion.evidenceHash !== body?.barcodeEvidenceHash) {
      throw new Error("PAYMENT_BARCODE_VERSION_CONFLICT");
    }
    if (body.orderReview !== undefined) {
      const scope = await loadInternalChinaFreightBarcodeReceiptEvidence(completion);
      const review = await recordOrderReview(scope, body.orderReview, body.previousHash);
      return Response.json({ ok: true, sourceHash: review.sourceHash });
    }
    const [barcodeEvidence, storedClose, admin, ledger] = await Promise.all([
      loadInternalChinaFreightBarcodeReceiptEvidence(completion),
      loadStoredInternalChinaForwarderClose(draftId),
      createSupabaseAdminClient(),
      loadChinaOrderLedger(),
    ]);
    if (storedClose) throw new Error("PAYMENT_ALREADY_CLOSED");
    if (ledger.error) throw new Error("PAYMENT_STORE_UNAVAILABLE");
    const reserved = new Set(ledger.commitments.filter(row =>
      row.sourceSystem === "fast-purchase-mvp" && row.sourceRunId === draftId
    ).map(row => row.barcode));
    if (barcodeEvidence.lines.some(line => !reserved.has(line.barcode))) {
      throw new Error("PAYMENT_DRAFT_BARCODE_CONFLICT");
    }

    if (!admin) throw new Error("PAYMENT_STORE_UNAVAILABLE");
    const evidenceInput = {
      draftId,
      cycleMonth: completion.cycleMonth,
      barcodeEvidenceHash: completion.evidenceHash,
      originalRows: body.rows,
      grandTotalCny: body.grandTotalCny,
      expected: barcodeEvidence.lines,
    };
    const hasPaidOrderProof = body.paidOrders !== undefined;
    const evidence = body.settlement !== undefined
      ? create1688SettledPaymentEvidence(evidenceInput, body.settlement)
      : hasPaidOrderProof
      ? create1688ImportedPaymentEvidence(evidenceInput, body.paidOrders)
      : create1688PaymentEvidence(evidenceInput);
    const sourceEventId = INTERNAL_CHINA_PAYMENT_SOURCE_PREFIX + draftId;
    const now = new Date().toISOString();
    const write = await admin.from("commerce_operation_runs").upsert({
        operation_type: INTERNAL_CHINA_PURCHASE_PREP_OPERATION_TYPE,
        status: "SUCCEEDED",
        source: "ops-center-1688-payment-evidence",
        source_event_id: sourceEventId,
        correlation_id: `purchase-run:${draftId}`,
        actor_type: "OPS_OPERATOR",
        input_snapshot: {
          draftId,
          cycleMonth: evidence.cycleMonth,
          paymentEvidenceHash: evidence.paymentEvidenceHash,
          ...(hasPaidOrderProof || evidence.settledOrders ? { paidOrderTotalsVerified: true } : {}),
        },
        result_snapshot: evidence,
        started_at: now,
        updated_at: now,
        finished_at: now,
    }, { onConflict: "source_event_id", ignoreDuplicates: true });
    if (write.error) throw new Error("PAYMENT_STORE_FAILED");
    const saved = await readStoredPayment(admin, draftId);
    if (!saved) throw new Error("PAYMENT_READBACK_FAILED");
    if (saved.paymentEvidenceHash !== evidence.paymentEvidenceHash) {
      throw new Error("PAYMENT_ALREADY_RECORDED");
    }
    return Response.json({ ok: true, paidTotalCny: saved.paidTotalFen / 100 });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "PAYMENT_STORE_FAILED";
    const [code, detail] = reason.split(":");
    const messages: Record<string, string> = {
      ORDER_REVIEW_SCOPE: "현재 차시 주문과 대조 대상이 다릅니다.",
      ORDER_REVIEW_CONFLICT: "새로운 대조 기록이 있습니다. 현재 원본으로 다시 조회하세요.",
      PAYMENT_SETTLEMENT_INVALID: "주문별 지불액·환불액 또는 품목 원가 자료를 확인해 주세요.",
      PAYMENT_SETTLEMENT_ORDER_CONFLICT: "주문의 실지출이 품목 합계 또는 취소 상태와 일치하지 않습니다. " + (detail ?? ""),
      PAYMENT_BARCODE_VERSION_CONFLICT: "바코드 완료 원본을 확인할 수 없습니다. 화면을 새로고침하세요.",
      PAYMENT_BARCODE_ORDER_INVALID: "바코드 원본에 유효한 1688 주문번호와 수량이 필요합니다.",
      PAYMENT_DRAFT_BARCODE_CONFLICT: "이 발주차시 원장에 없는 B-code가 바코드 원본에 포함되어 있습니다.",
      PAYMENT_ORDER_QUANTITY_CONFLICT: `주문번호·B-code·수량이 바코드 원본과 다릅니다. ${detail ?? ""}`,
      PAYMENT_LINE_INVALID_OR_DUPLICATE: `중복 또는 잘못된 결제 줄을 확인하세요. ${detail ?? ""}`,
      PAYMENT_ROW_INVALID: `결제 자료 ${detail ?? ""}번째 줄의 6개 열을 확인하세요.`,
      PAYMENT_ROWS_INVALID: "결제 자료를 붙여넣고 다시 확인하세요.",
      PAYMENT_CNY_INVALID: "1688 실결제 총액을 위안으로 입력하세요.",
      PAYMENT_GRAND_TOTAL_CONFLICT: "각 행의 상품대금·운임·1688 서비스비 합계가 입력한 실결제 총액과 다릅니다.",
      PAYMENT_PAID_ORDERS_REQUIRED: "결제 완료 원본의 주문별 금액이 필요합니다.",
      PAYMENT_PAID_ORDER_INVALID: `주문번호가 잘못됐거나 결제 기록이 중복됐습니다. ${detail ?? ""}`,
      PAYMENT_PAID_ORDER_UNEXPECTED: `이 차시의 바코드 원본에 없는 결제 주문입니다. ${detail ?? ""}`,
      PAYMENT_PAID_ORDER_NOT_SETTLED: `결제 완료가 확인되지 않은 주문입니다. 취소와 환불 여부를 확인하세요. ${detail ?? ""}`,
      PAYMENT_PAID_ORDER_TOTAL_CONFLICT: `주문별 결제 합계가 1688 원본과 다릅니다. ${detail ?? ""}`,
      PAYMENT_PAID_ORDER_MISSING: `결제 완료 자료에서 이 차시 주문을 찾지 못했습니다. ${detail ?? ""}`,
      PAYMENT_ALREADY_CLOSED: "배송대행 비용이 마감된 차시입니다. 기존 원가를 확인하세요.",
      PAYMENT_ALREADY_RECORDED: "이 발주차시에 다른 내용의 실결제 자료가 이미 기록되어 있습니다.",
      PAYMENT_REFUND_REQUEST_INVALID: "환불 신청번호와 신청 금액을 확인해 주세요.",
      PAYMENT_REFUND_REQUEST_CONFLICT: "같은 환불 신청번호의 주문 또는 금액이 다릅니다.",
    };
    return Response.json({
      ok: false,
      code,
      message: messages[code] ?? "실결제 자료를 확인하지 못했습니다. 새로고침 후 등록 상태를 확인하세요.",
    }, { status: messages[code] ? 409 : 503 });
  }
}
