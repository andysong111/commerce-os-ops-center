import { PageHeader } from "@/components/PageHeader";
import { kstDay } from "@/lib/bcodeSalesClaims";
import { SalesClaimsPanel } from "./SalesClaimsPanel";

export const dynamic = "force-dynamic";

export default function SalesClaimsPage() {
  return (
    <>
      <PageHeader
        title="B코드별 매출·클레임"
        description="샵플링 수집일 기준으로 상품별 주문매출과 클레임 접수 추이를 비교합니다."
      />
      <SalesClaimsPanel today={kstDay()} />
    </>
  );
}
