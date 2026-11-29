import { readChinaLinkUsage } from "../../public/product-launch-tracker-app/lib/china-product-links.mjs";
import { saurusLaunchMaterials, saurusProductBCodes } from "./aiSaurusLaunchMaterials.ts";

export type SaurusCardLink = { label: string; url: string; group: "상품 링크" | "저장된 이미지" };

export function saurusCardLinks(item: Record<string, unknown>, workSource: string) {
  const entries: SaurusCardLink[] = [];
  function add(group: SaurusCardLink["group"], label: string, raw: unknown) {
    if (typeof raw !== "string" || !raw.trim()) return;
    const url = URL.parse(raw.trim());
    if (url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
      entries.push({ group, label, url: url.href });
    }
  }
  const usage = readChinaLinkUsage(item);
  const separate = Boolean(usage.purchaseUrl || usage.detailPageUrl);
  add("상품 링크", separate ? "공통 링크 (개별 링크 사용 중)" : "공통 · 발주 1순위 및 상세페이지 제작", usage.commonUrl);
  add("상품 링크", "상세페이지 제작용", usage.detailPageUrl);
  add("상품 링크", "발주용 1순위", usage.purchaseUrl);
  usage.purchaseAlternates.forEach((url: string, index: number) => add("상품 링크", "발주용 " + (index + 2) + "순위", url));
  if (workSource && workSource !== (separate ? usage.detailPageUrl : usage.commonUrl)) add("상품 링크", "이번 작업에 사용한 제작용 링크", workSource);
  if (Array.isArray(item.orderOptions)) {
    for (const option of item.orderOptions) {
      if (!option || typeof option !== "object") continue;
      const code = saurusProductBCodes({ orderOptions: [option] })[0];
      const label = [code, option.saleOption].filter(Boolean).join(" · ");
      if (label) add("상품 링크", label + " 발주 링크", option.supplierLink);
    }
  }
  const images = saurusLaunchMaterials(item);
  add("저장된 이미지", "대표 이미지", images.mainImageUrl);
  images.additionalImageUrls.forEach((url, index) => add("저장된 이미지", "부가 이미지 " + (index + 1), url));
  add("저장된 이미지", "상세페이지 이미지", images.detailImageUrl);
  return entries;
}
