import PartnerCatalog from "@/components/partnerCatalog/PartnerCatalog";

export const metadata = {
  title: "도매매 상품 찾기 · 도소매사우루스",
  robots: { index:false, follow:false }, referrer: "no-referrer" as const,
};

export default function Page() {
  return <PartnerCatalog partner />;
}
