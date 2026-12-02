import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import {
  recalculatePurchaseCycleDraftInline,
  type InlinePurchaseCycleDraftRecalculationRequest,
} from "@/lib/purchaseCyclePreflightDraft";
import { parsePurchaseDraftRecalculationError } from "@/lib/purchaseDraftRecalculationError";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 600;

function errorMessage(code: string, inputsSaved = false, raw = "") {
  if (code === "PURCHASE_DRAFT_RECALCULATION_FAILED_AFTER_INPUT_SAVE") {
    return "선택한 대략 재고 또는 단종예정 정책은 저장됐지만 최신 판매·예산 자료 재계산이 끝나지 않았습니다. 현재 Draft는 유지되며 잠시 후 재계산만 다시 누르면 됩니다.";
  }
  if (code === "FAST_PURCHASE_MONTHLY_CYCLE_CLOSED") {
    return "이번 달 발주 사이클이 이미 마감되어 초안을 바꿀 수 없습니다.";
  }
  if (
    code === "PURCHASE_DRAFT_REGENERATION_ACTIVE_DRAFT_CHANGED" ||
    code === "PURCHASE_DRAFT_REGENERATION_ALREADY_PROGRESSING"
  ) {
    return "현재 Draft의 주문·입고 상태가 바뀌었습니다. 화면을 새로고침한 뒤 다시 확인하세요.";
  }
  if (code === "PURCHASE_CYCLE_DRAFT_NOT_READY") {
    return "최신 판매·재고 자료에서 발주 가능한 다음 순위를 만들지 못했습니다. 현재 Draft는 그대로 유지했습니다.";
  }
  if (code === "PURCHASE_DRAFT_REPLACEMENT_SOURCE_REVIEW_REQUIRED") {
    return inputsSaved
      ? "대략 재고·단종예정 저장은 완료됐지만 기존 Draft 일부 품목의 최신 제외 근거를 확인하지 못해 새 발주안 저장을 중단했습니다. 같은 버튼을 반복해서 누르지 말고 최신자료 상태를 확인하세요. 현재 Draft는 그대로 유지했습니다."
      : "이전 Draft의 자동추천 품목이 최신 판매·재고 근거로 다시 판정되지 않았습니다. 불완전한 발주안은 저장하지 않았으며 현재 Draft를 그대로 유지했습니다.";
  }
  if (code === "OPERATOR_QUANTITY_OVERRIDES_INVALID") {
    return "수량은 SKU당 1개 이상 9,999개 이하의 정수로 입력하세요.";
  }
  if (code === "PURCHASE_DRAFT_DIRECT_EDIT_BUNDLE_UNIT_INVALID") {
    return `이 상품은 소분단위가 ${raw.split(":").at(-1) || 5}개입니다.`;
  }
  if (code === "REPLACEMENT_DRAFT_SNAPSHOT_INVALID") {
    return "현재 Draft의 일부 수량을 검증하지 못했습니다. 입력은 유지했으므로 잠시 후 다시 계산하세요.";
  }
  return "발주안 재계산을 완료하지 못했습니다. 현재 Draft는 그대로 유지했습니다.";
}

export async function POST(request: Request) {
  if (!isSameOriginOpsRequest(request)) {
    return Response.json(
      { ok: false, code: "PURCHASE_CYCLE_DRAFT_UNAUTHORIZED" },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }
  try {
    const input = (await request.json()) as InlinePurchaseCycleDraftRecalculationRequest;
    const result = await recalculatePurchaseCycleDraftInline(input);
    return Response.json(
      {
        ok: true,
        ...result,
        message: "manualSelection" in result ? `수동 발주초안의 재고 ${result.savedStockBandCount}종과 단종예정 ${result.savedDiscontinuationCount}종을 반영했습니다. 선택한 품목과 수량으로 예산을 확인하세요.` : result.manualFallbackUsed
          ? `대략 재고 ${result.savedStockBandCount}종 · 단종예정 ${result.savedDiscontinuationCount}종을 저장하고 현재 화면의 변경을 반영했습니다. 제거 ${result.removedCount}종 · 수량변경 ${result.changedCount}종입니다. 초록색 재고 선택은 저장·적용 완료 기록이라 재계산 후에도 남습니다. 최신 검증자료에서 다음 우선순위 상품을 확보하지 못해 추가는 0종이며, 실제 1688 주문·결제는 실행하지 않았습니다.`
          : `대략 재고 ${result.savedStockBandCount}종 · 단종예정 ${result.savedDiscontinuationCount}종을 저장하고 발주안을 다시 계산했습니다. 제거 ${result.removedCount}종 · 추가 ${result.addedCount}종 · 수량변경 ${result.changedCount}종이며 남은 예산은 다음 우선순위에 다시 배정했습니다. 초록색 재고 선택은 저장·적용 완료 기록이라 재계산 후에도 남습니다. 실제 1688 주문·결제는 실행하지 않았습니다.`,
      },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    const raw = error instanceof Error ? error.message : "PURCHASE_CYCLE_INLINE_RECALCULATION_FAILED";
    const parsed = parsePurchaseDraftRecalculationError(raw);
    const { code } = parsed;
    const conflict = [
      "FAST_PURCHASE_MONTHLY_CYCLE_CLOSED",
      "PURCHASE_DRAFT_REGENERATION_ACTIVE_DRAFT_CHANGED",
      "PURCHASE_DRAFT_REGENERATION_ALREADY_PROGRESSING",
    ].includes(code);
    return Response.json(
      {
        ok: false,
        code,
        message: errorMessage(code, parsed.inputsSaved, raw),
        inputsSaved: parsed.inputsSaved,
        savedStockBandCount: parsed.savedStockBandCount,
        savedDiscontinuationCount: parsed.savedDiscontinuationCount,
        externalOrderExecuted: false,
      },
      {
        status: conflict ? 409 : 400,
        headers: { "cache-control": "no-store" },
      },
    );
  }
}
