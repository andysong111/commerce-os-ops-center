export const remainingFilters = ["전체", "확정 변경", "반영 일치", "옵션 연결 확인", "정책 확인", "판매처 확인", "연동 없음", "제외"] as const;
export type RemainingFilter = typeof remainingFilters[number];
export type RemainingScope = "waiting" | "cycle" | "ledger";
