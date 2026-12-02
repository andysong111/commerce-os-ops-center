import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { manualRunSourcing } from "@/lib/manualRunSourcing";
export const maxDuration = 600;
const messages: Record<string, string> = {
  INTERNAL_CHINA_MONTHLY_CLOSE_LOCKED: "이미 마감한 발주월에는 신규상품을 추가할 수 없습니다.",
  MANUAL_SOURCE_SELECTION_INVALID: "이번 차시에 넣을 신규상품 옵션을 1~20개 선택하세요.",
  MANUAL_SOURCE_SELECTION_CHANGED: "선택과 현재 배정 결과가 다릅니다. 후보 상태와 수량을 다시 확인하세요.",
  MANUAL_SOURCE_BUDGET_REQUIRED: "이 차시의 신규소싱 예산이 0원입니다.",
  MANUAL_SOURCE_PLAN_BLOCKED: "소싱 예산·창고·상품 검증을 확인하세요.",
  MANUAL_SOURCE_DRAFT_CLOSED: "주문이 진행된 차시에는 신규상품을 추가할 수 없습니다.",
  MANUAL_SOURCE_CONFIRM_INCOMPLETE:
    "일부 예약의 확정이 끝나지 않았습니다. 후보를 유지한 상태로 예약 결과를 다시 조회하세요.",
  MANUAL_SOURCE_RECEIPT_MISMATCH: "이 차시의 예약과 상품 옵션을 대조하지 못했습니다. 예약 내역을 확인하세요.",
  MANUAL_SOURCE_ENGINE_UPDATE_REQUIRED: "소싱엔진의 차시 지정 기능을 먼저 업데이트해야 합니다.",
};
export async function POST(request: Request, context: { params: Promise<{ draftId: string }> }) {
  if (!isSameOriginOpsRequest(request)) return Response.json({ ok: false }, { status: 401 });
  try {
    const { draftId } = await context.params;
    const body = await request.json();
    if (
      !["preview", "confirm"].includes(body?.action) ||
      (body.action === "confirm" && !/^sha256:[a-f0-9]{64}$/.test(body.decision ?? ""))
    ) {
      return Response.json(
        { ok: false, message: "현재 선택으로 미리보기를 먼저 실행하세요." },
        { status: 400 },
      );
    }
    const result = await manualRunSourcing(
      draftId,
      body.choices,
      body.action === "confirm" ? body.decision : null,
    );
    return Response.json({ ok: true, ...result, externalOrderExecuted: false });
  } catch (error) {
    const code = error instanceof Error ? error.message.split(":")[0] : "MANUAL_SOURCE_FAILED";
    return Response.json(
      {
        ok: false,
        code,
        message:
          messages[code] ?? "현재 소싱 자료를 확인할 수 없습니다. 입력한 후보를 유지하고 다시 조회하세요.",
      },
      { status: 409 },
    );
  }
}
