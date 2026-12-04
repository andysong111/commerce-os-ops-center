import { DOMEGGOOK_RENEWAL_TITLE } from "../../../shared/domeggook-stock-report.mjs";
import { PageHeader } from "@/components/PageHeader";
import { DomeggookPeriodExtensionHistoryCard } from "@/components/domeggook-period-extension/DomeggookPeriodExtensionHistoryCard";

export default function DomeggookPeriodExtensionPage() {
  return (
    <>
      <PageHeader
        eyebrow="COMMERCE OS · 판매채널 유지관리"
        title={DOMEGGOOK_RENEWAL_TITLE}
        description="계정별 기간연장 결과와 판매수량이 9,999개로 갱신된 상품 수를 확인합니다."
      />
      <DomeggookPeriodExtensionHistoryCard />
    </>
  );
}
