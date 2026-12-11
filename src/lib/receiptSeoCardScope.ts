import type { ReceiptSeoLine } from "./receiptSeoPortfolio";

type Row = Record<string, unknown>;
export type ReceiptScopeOption = { barcode: string; label: string; supplierOption: string; optionBarcodeNo: string; quantity: number; unitCostKrw: number };
export type ReceiptCardScope = {
  schema: number; owner: string; draftId: string; receiptId: string; itemId: string; model: string; productName: string;
  optionName: string; sourceGoodsKeys: string[]; category: string; mainImage: string; detailImages: string[]; unitsPerOrder: number;
  supplierUrl: string; options: ReceiptScopeOption[];
};
const unique = (v: string[]) => new Set(v).size === v.length;
const secureUrl = (s: string) => typeof s === "string" && /^https:\/\/[^\s"'<>]+$/.test(s);
export function checkReceiptCardScope(scope: ReceiptCardScope, owner: string, draftId: string, lines: ReceiptSeoLine[], projections: Map<string,string>, approvalStatus = "SUCCEEDED", timing = "") {
  if (scope.schema !== 1 || scope.owner !== owner || scope.draftId !== draftId || !scope.itemId || !scope.model || !scope.receiptId ||
      !Array.isArray(scope.options) || !scope.options.length || !unique(scope.options.map(o=>o.barcode)) ||
      !unique(scope.options.map(o=>o.optionBarcodeNo)) || !unique(scope.options.map(o=>o.label)) ||
      !scope.optionName || !scope.category || !secureUrl(scope.mainImage) || !Array.isArray(scope.detailImages) || !scope.detailImages.length ||
      !scope.detailImages.every(secureUrl) || !/^https:\/\/detail\.1688\.com\/offer\/\d+\.html$/.test(scope.supplierUrl) ||
      !scope.sourceGoodsKeys?.length || !unique(scope.sourceGoodsKeys) || !scope.sourceGoodsKeys.every(k=>/^\d+$/.test(k)) ||
      !Number.isSafeInteger(scope.unitsPerOrder) || scope.unitsPerOrder <= 0)
    throw Error("차시별 출시 카드 승인 자료가 올바르지 않습니다.");
  const source = lines.filter(l => l.draftId === draftId && l.model === scope.model);
  if (source.length !== scope.options.length || !scope.options.every(o => {
    const match = source.filter(l=>l.barcode===o.barcode);
    const l=match[0];
    return match.length===1 && l.receiptId===scope.receiptId && l.costVerified && l.quantity===o.quantity &&
      l.registrationCost?.unitCostKrw===o.unitCostKrw && l.optionBarcodeNo===o.optionBarcodeNo &&
      l.supplierOption===o.supplierOption && Boolean(o.label?.trim()) && /^\d{12}$/.test(o.optionBarcodeNo) &&
      projections.get(o.barcode)===o.optionBarcodeNo;
  })) throw Error("승인된 입고 옵션·수량·원가·숫자 바코드가 현재 원장과 다릅니다.");
  const reason = receiptCardReviewReason(scope,approvalStatus,timing);
  if (reason) throw Error(reason);
}

export function receiptCardReviewReason(scope:ReceiptCardScope, status:string, timing:string) {
  if (status === "SUCCEEDED") return undefined;
  const next = timing === "final_review" ? "다른 상품 처리 후 마지막에 등록 여부 확인" : "등록 승인 대기";
  return `${scope.model} ${scope.productName} · 입고 옵션 ${scope.options.length}개 대조 완료 · ${next}`;
}

export function receiptScopedCard(item: Row, scope?: ReceiptCardScope): Row {
  if (!scope) return item;
  if (item.id!==scope.itemId || item.modelNumber!==scope.model || item.productName!==scope.productName)
    throw Error("회차 승인과 출시 카드의 상품 정보가 다릅니다.");
  return {...item, barcode:scope.options[0].barcode, shoplingCategory:scope.category,
    primaryChinaProductLink:scope.supplierUrl, chinaProductLinks:[scope.supplierUrl],
    detailPageSource:{primaryUrl:scope.supplierUrl,urls:[scope.supplierUrl]},
    detailPageAsset:{mainImageUrl:scope.mainImage,additionalImageUrls:[],html:scope.detailImages.map(src=>'<img src="'+src+'">').join('')},
    orderOptions:scope.options.map(o=>({barcode:o.barcode,optionBarcodeNo:o.optionBarcodeNo,optionName:scope.optionName,
      saleOption:o.label,chinaOption:o.supplierOption,unitsPerOrder:scope.unitsPerOrder,unitCostKrw:o.unitCostKrw,
      baseSalePriceKrw:o.unitCostKrw*scope.unitsPerOrder*2}))};
}
