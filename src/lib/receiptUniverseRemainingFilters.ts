export const remainingFilters = ["전체", "확정 변경", "반영 일치", "이번 차시 정상", "복구 연동 확인", "조회 불가 인계", "옵션 연결 확인", "정책 확인", "판매처 확인", "연동 없음", "제외"] as const;
export type RemainingKind = Exclude<typeof remainingFilters[number], "전체" | "연동 없음">;
export type RemainingFilter = typeof remainingFilters[number] | "남은 항목";
export function needsRemainingReview(kind: RemainingKind) {
  return kind !== "반영 일치" && kind !== "이번 차시 정상" && kind !== "제외" && kind !== "복구 연동 확인" && kind !== "조회 불가 인계";
}
export type RemainingScope = "waiting" | "cycle" | "ledger";
