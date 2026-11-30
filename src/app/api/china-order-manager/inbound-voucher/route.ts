import {
  mobileWorkCenterConfig,
  verifyMobileWorkCenterAgent,
} from "@/lib/mobileWorkCenterAuth";
import { readOrderReview } from "@/lib/purchaseOrderReviewStore";
import {
  isSameOriginOpsRequest,
  temporaryOpsIdentity,
} from "@/lib/opsLoginBypass";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  inboundSourceContext,
  stageInboundProposal,
} from "@/lib/confirmedInboundVoucherStore";
import { postConfirmedInboundVoucher } from "@/lib/postConfirmedInboundVoucher";

export const runtime = "nodejs";
export const maxDuration = 300;
async function authorize(request: Request) {
  if (request.headers.has("authorization")) {
    const agent = mobileWorkCenterConfig();
    return agent && verifyMobileWorkCenterAgent(request, agent.agentToken)
      ? null
      : Response.json(
          { ok: false, message: "등록된 업무 PC 인증이 필요합니다." },
          { status: 403 },
        );
  }
  if (!isSameOriginOpsRequest(request))
    return Response.json(
      { ok: false, message: "업무센터에서 실행해 주세요." },
      { status: 403 },
    );
  const server = await createSupabaseServerClient();
  const user = (await server?.auth.getUser())?.data.user;
  if (
    !user ||
    user.id !==
      (mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId)
  )
    return Response.json(
      {
        ok: false,
        message: "전표를 저장하려면 운영자 계정으로 로그인해 주세요.",
      },
      { status: 403 },
    );
  return null;
}
export async function POST(request: Request) {
  const denied = await authorize(request);
  if (denied) return denied;
  try {
    const text = await request.text();
    if (text.length > 600000)
      return Response.json(
        { ok: false, message: "원가 자료가 너무 큽니다." },
        { status: 413 },
      );
    const body = JSON.parse(text);
    if (!/^fast-purchase-draft:[a-f0-9]{20}$/.test(body?.draftId))
      throw new Error("INBOUND_VOUCHER_SCOPE");
    if (body.action === "context") {
      const { physical, invoice, evidence } = await inboundSourceContext(
        body.draftId,
      );
      const review = await readOrderReview(evidence);
      return Response.json({
        ok: true,
        physical,
        invoice,
        reviewHash: review?.sourceHash ?? null,
      });
    }
    if (body.action === "preview" || body.action === "stage") {
      const summary = await stageInboundProposal(
        body.draftId,
        body.schedule,
        body.action === "preview",
      );
      return Response.json({ ok: true, ...summary });
    }
    if (!["post","locations"].includes(body.action) || !/^[a-f0-9]{64}$/.test(body.hash))
      throw new Error("INBOUND_VOUCHER_SCOPE");
    return Response.json({
      ok: true,
      ...(await postConfirmedInboundVoucher(body.draftId, body.hash, body.action === "locations")),
    });
  } catch (error) {
    const code = error instanceof Error ? error.message.split(":")[0] : "";
    const reasons: Record<string, string> = {
      INBOUND_VOUCHER_SAVED_FX:
        "이 차시의 ECB 기준환율을 발주초안에 저장한 뒤 원가 전표를 다시 준비해 주세요.",
      INBOUND_VOUCHER_ORDER_TOTAL:
        "품목별 원가 합과 주문 총액을 확인해 주세요.",
      INBOUND_VOUCHER_QUANTITY: "온돌패스 실입고와 원가 자료 수량이 다릅니다.",
      INBOUND_VOUCHER_PHYSICAL: "온돌패스 실입고 확정이 필요합니다.",
      INBOUND_VOUCHER_CHANGED: "저장한 전표와 현재 입고·원가 근거가 다릅니다.",
      INBOUND_VOUCHER_INVOICE: "최종 청구액을 먼저 저장해 주세요.",
      INBOUND_VOUCHER_EXISTING_RECEIPT:
        "이미 입고한 전표가 있어 중복 반영을 중단했습니다.",
    };
    return Response.json(
      {
        ok: false,
        message:
          reasons[code] ?? "입고 전표의 근거와 저장 결과를 확인해 주세요.",
        code: /^[A-Z0-9_]+$/.test(code) ? code : "INBOUND_VOUCHER_INVALID",
      },
      { status: 409 },
    );
  }
}
