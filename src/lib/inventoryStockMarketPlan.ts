import { boundToStockChild, originalStockSubmit } from "./receiptOnSaleCore";
import type { ShoplingStockDesiredStatus as Target } from "./inventoryStockControl";
import type { ShoplingOptionVariant } from "./shopling/shoplingOptionStatus";

export type StockLeg = { option: boolean; target: Target; sent: number };
export type StockProduct = {
  key: string;
  optionId?: string;
  legs: StockLeg[];
  names?: string[];
  issue?: string;
};
export type StockPlan = {
  barcode: string;
  target: Target;
  products: StockProduct[];
  submitted: number;
  warnings: number;
};
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const option = "OPTION_SEND",
  product = "PRODUCT_SALE_STATUS_SEND";
const state = (v: Target) => (v === "SOLD_OUT" ? "C" : "B");
const desired = (v: unknown): v is Target => v === "SOLD_OUT" || v === "ON_SALE";

// The original submit is immutable. A later A21 list can corroborate it, never replace it.
export function stockMarketPlan(input: unknown): StockPlan | null {
  const s = rec(input),
    e = rec(s.evidence);
  const target = s.desiredStatus,
    job = s.jobId,
    owner = e.dispatchJobId ?? job;
  const api = e.stockStateApiEvidence,
    receipts = e.stockStateGroupReceipts;
  if (
    s.outcome !== "SUCCEEDED" ||
    !desired(target) ||
    typeof s.barcode !== "string" ||
    !/^B[A-Z]{1,2}\d+-\d+$/.test(s.barcode) ||
    typeof job !== "string" ||
    !job ||
    typeof owner !== "string" ||
    (owner !== job && !owner.startsWith(job + ":")) ||
    e.code !== "SHOPLING_HF102_MARKET_PLAN_ACCEPTED" ||
    e.stockPlanComplete !== true ||
    e.responsibilityReceiptAccepted !== true ||
    e.coalescedTransmission !== false ||
    !Array.isArray(e.coalescedJobIds) ||
    e.coalescedJobIds.length !== 1 ||
    e.coalescedJobIds[0] !== owner ||
    !Array.isArray(api) ||
    !api.length ||
    !Array.isArray(receipts) ||
    !receipts.length
  )
    return null;
  const products = new Map<string, StockProduct>();
  const groups = new Map<string, string[]>();
  for (const raw of api) {
    const a = rec(raw),
      key = a.matchedGoodsKey,
      op = rec(a.optionReceipt),
      parent = rec(a.productReceipt);
    if (
      typeof key !== "string" ||
      !/^\d+$/.test(key) ||
      products.has(key) ||
      a.barcode !== s.barcode ||
      a.desiredStatus !== target ||
      ![option, product].includes(String(a.transmissionKind))
    )
      return null;
    const p: StockProduct = { key, legs: [] };
    products.set(key, p);
    if (a.transmissionKind === option) {
      if (!op.optionId || op.statusAfter !== state(target) || op.desiredStatus !== target) return null;
      p.optionId = String(op.optionId);
    }
    if (a.transmissionKind === product && parent.desiredStatus !== target) return null;
    for (const lane of [option, product]) {
      if (lane === option && a.transmissionKind !== option) continue;
      if (lane === product && !a.productReceipt) continue;
      const proof = lane === option ? op : parent;
      if (
        !desired(proof.desiredStatus) ||
        proof.statusAfter !== state(proof.desiredStatus) ||
        proof.matchedGoodsKey !== key ||
        proof.barcode !== s.barcode
      )
        return null;
      const id = lane + ":" + proof.desiredStatus;
      const keys = groups.get(id) ?? [];
      keys.push(key);
      groups.set(id, keys);
    }
  }
  let index = 0,
    batch = 0,
    submitted = 0,
    last = 0;
  const popups = new Set<number>();
  for (const lane of [option, product])
    for (const value of ["ON_SALE", "SOLD_OUT"] as const) {
      const keys = groups.get(lane + ":" + value) ?? [];
      for (let i = 0; i < keys.length; i += 200, batch++) {
        const group = keys.slice(i, i + 200);
        for (let offset = 0; offset < group.length; ) {
          const r = rec(receipts[index++]),
            proof = rec(rec(r.evidence).originalSubmitReceipt);
          const actual = r.goodsKeys,
            kind = lane === option ? "OPTION" : "SINGLE";
          if (
            !Array.isArray(actual) ||
            !actual.length ||
            actual.length > group.length - offset ||
            !actual.every((k, j) => k === group[offset + j]) ||
            r.transmissionKind !== lane ||
            !originalStockSubmit(proof, kind, actual.join(","), value) ||
            !boundToStockChild(
              String(proof.receiptKey),
              kind,
              actual.join(","),
              owner + "/a21/" + batch + "/" + offset,
            ) ||
            r.acceptedPopupTabId !== proof.popupTabId ||
            popups.has(Number(proof.popupTabId)) ||
            !Number.isSafeInteger(proof.invokedAt) ||
            Number(proof.invokedAt) <= last ||
            !Number.isSafeInteger(proof.payloadCount) ||
            Number(proof.payloadCount) < 1
          )
            return null;
          last = Number(proof.invokedAt);
          popups.add(Number(proof.popupTabId));
          submitted += Number(proof.payloadCount);
          for (const key of actual)
            products.get(key)!.legs.push({ option: lane === option, target: value, sent: last });
          offset += actual.length;
        }
      }
    }
  if (
    index !== receipts.length ||
    !Number.isFinite(Date.parse(String(s.occurredAt))) ||
    last > Date.parse(String(s.occurredAt)) + 60000 ||
    [...products.values()].some((p) => !p.legs.length)
  )
    return null;
  return {
    barcode: s.barcode,
    target,
    products: [...products.values()],
    submitted,
    warnings: Number(e.marketFailureCount) || 0,
  };
}

export const optionValue = (s: string) => s.normalize("NFKC").replace(/[\s/]/g, "").toLowerCase();

export function matchStockProduct(
  p: StockProduct,
  plan: StockPlan,
  rows: ShoplingOptionVariant[],
): StockProduct {
  const variants = rows.filter((v) => v.goodsKey === p.key && v.optionStatus !== "X");
  const exact = variants.filter(
    (v) => v.partnerOptionCode === plan.barcode && (!p.optionId || p.optionId === v.optionId),
  );
  if (exact.length !== 1 || (!p.optionId && variants.length !== 1))
    return { ...p, issue: "B코드·옵션 연결 변경" };
  const v = exact[0],
    parent = p.legs.find((l) => !l.option);
  if (
    (parent && v.productSaleStatus !== state(parent.target)) ||
    !["B", "C"].includes(v.productSaleStatus) ||
    (p.optionId && v.optionStatus !== state(plan.target))
  )
    return { ...p, issue: "샵플링 현재 상품·옵션 상태 변경" };
  if (!p.optionId) return p;
  const names = (v: ShoplingOptionVariant) => v.selection.map((o) => o.value.trim()).join(" / ");
  const label = names(v);
  if (!optionValue(label) || variants.filter((x) => optionValue(names(x)) === optionValue(label)).length !== 1)
    return { ...p, issue: "옵션명 누락·중복" };
  return { ...p, names: [label, v.selection.map((o) => o.title + ": " + o.value).join(" / ")] };
}
