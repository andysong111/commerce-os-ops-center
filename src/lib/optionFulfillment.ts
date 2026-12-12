export type DispatchPart = { barcode: string; quantity: number };
const bcode = /^B[A-Z]{2}\d+-\d+$/;
const positive = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

export function parseDispatchParts(value: string): DispatchPart[] {
  const parts = value.trim().toUpperCase().split(/\s*\+\s*/).map(s => {
    const match = /^(B[A-Z]{2}\d+-\d+)\s*[*×]\s*(\d+)$/.exec(s.trim());
    if (!match || !positive(Number(match[2]))) throw Error("출고 구성을 B코드 × 수량으로 입력하세요.");
    return { barcode: match[1], quantity: Number(match[2]) };
  });
  if (new Set(parts.map(p => p.barcode)).size !== parts.length)
    throw Error("같은 출고 B코드의 수량을 한 항목으로 합쳐 주세요.");
  return parts;
}

export function formatDispatchParts(parts: unknown): string {
  if (!Array.isArray(parts) || !parts.length) return "";
  return parts.map(p => {
    if (!p || !bcode.test(p.barcode) || !positive(p.quantity)) throw Error("출고 B코드와 수량을 확인하세요.");
    return p.barcode + " × " + p.quantity;
  }).join(" + ");
}

export function optionDispatchParts(option: Record<string, unknown>, barcode: string, pricedUnits?: number) {
  const composition = option.setComposition ?? option.bundleComposition ?? option.composition;
  let oldParts: DispatchPart[] | undefined;
  if (Array.isArray(composition) && composition.length) {
    const totals = new Map<string,number>();
    for (const part of composition) {
      const code = String(part?.bCode ?? part?.barcode ?? part?.locationCode ?? part?.location_code ?? "").trim().toUpperCase();
      const n = Number(part?.quantity ?? part?.qty);
      if (!bcode.test(code) || !positive(n)) throw Error("저장된 세트 출고 B코드·수량을 확인하세요.");
      totals.set(code,(totals.get(code) ?? 0)+n);
    }
    oldParts = [...totals].map(([barcode,quantity])=>({barcode,quantity}));
  }
  if (option.dispatchParts != null || oldParts) {
    const parts = parseDispatchParts(formatDispatchParts(option.dispatchParts ?? oldParts));
    if (oldParts && (oldParts.length!==parts.length || oldParts.some(p=>!parts.some(v=>v.barcode===p.barcode && v.quantity===p.quantity))))
      throw Error("저장된 세트 구성과 입력한 출고 구성이 다릅니다.");
    if (parts.length === 1 && parts[0].barcode === barcode && pricedUnits !== undefined && pricedUnits !== parts[0].quantity)
      throw Error(barcode + " 출고 구성과 가격 계산 수량이 다릅니다.");
    return parts;
  }
  const stated = option.unitsPerOrder == null ? undefined : Number(option.unitsPerOrder);
  if (stated !== undefined && (!positive(stated) || pricedUnits !== undefined && stated !== pricedUnits))
    throw Error(barcode + " 옵션 출고 수량을 확인하세요.");
  const quantity = stated ?? (/^(단품|낱개|1개|1개입)$/.test(String(option.saleOption ?? "").trim()) ? 1 : undefined);
  if (quantity !== undefined && pricedUnits !== undefined && quantity !== pricedUnits) throw Error(barcode + " 가격 계산 수량과 출고 수량을 확인하세요.");
  return bcode.test(barcode) && positive(quantity) ? [{ barcode, quantity: quantity! }] : undefined;
}

/** Only the upload queue enforces completeness. Historical receipts and unsubmitted drafts can still be read. */
export function requireDispatchParts(payload: { channels: { options: {saleOption: string; dispatchParts?: DispatchPart[]}[] }[] }) {
  for (const channel of payload.channels) for (const option of channel.options) {
    if (!option.dispatchParts?.length) throw Error(option.saleOption + " · 상품 편집에서 1회 주문의 출고 B코드와 수량을 확인하세요.");
    parseDispatchParts(formatDispatchParts(option.dispatchParts));
  }
}
