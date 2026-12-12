"use client";

import { checkNewPurchaseLinks, SupplierPurchaseNotice } from "@/components/SupplierPurchaseNotice";
import { FixedSellingCostPanel } from "@/components/china-order-manager/FixedSellingCostPanel";
import Link from "next/link";
import { formatDispatchParts, parseDispatchParts } from "@/lib/optionFulfillment";
import { requestLaunchEditorJson } from "@/lib/productLaunchEditorRequest";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MAX_CHINA_PRODUCT_LINKS,
  addChinaPurchaseAlternate,
  changedChinaPurchaseLinks,
  chinaLinkUsagePatch,
  normalizeChinaLinkUsage,
  readChinaLinkUsage,
  setChinaLinkUsageInput,
  replaceWithPurchaseAlternate,
  type ChinaLinkUsage,
} from "../../../public/product-launch-tracker-app/lib/china-product-links.mjs";
import {
  productLaunchSalePriceFromUnitCostKrw,
  roundUpProductLaunchPriceKrw,
} from "@/lib/productLaunchPricePolicy";
import {
  SEO_REQUIRED_SEARCH_KEYWORD_LIMIT,
  SEO_REQUIRED_TITLE_KEYWORD_LIMIT,
  compactSeoRequiredTitleInput,
  normalizeSeoRequiredKeywords,
  parseSeoRequiredKeywordList,
} from "@/lib/seoRequiredKeywords";

const ITEM_API = "/api/product-launch-tracker/normalized-optimized";
const OPTION_BARCODE_PATTERN = /^\d{12}$/;
const B_CODE_PATTERN = /^B[A-Z]{2}\d+-\d+$/;

type UnknownRecord = Record<string, unknown>;

type OrderOption = UnknownRecord & {
  id: string;
  optionName: string;
  saleOption: string;
  chinaOption: string;
  barcode: string;
  optionBarcodeNo: string;
  baseSalePriceKrw: number;
  unitCostKrw: number;
};

type EditorItem = UnknownRecord & {
  id: string;
  workBatch: string;
  warehouseLocation: string;
  barcode: string;
  modelNumber: string;
  productName: string;
  shoplingCategory: string;
  selfCodeBase: string;
  notes: string;
  requiredTitleKeywords: string[];
  requiredSearchKeywords: string[];
  orderOptions: OrderOption[];
  detailPageAsset: UnknownRecord;
};

type FormState = {
  workBatch: string;
  warehouseLocation: string;
  barcode: string;
  modelNumber: string;
  productName: string;
  shoplingCategory: string;
  selfCodeBase: string;
  notes: string;
  requiredTitleKeywords: string;
  requiredSearchKeywords: string;
  chinaLinkUsage: ChinaLinkUsage;
  detailHtml: string;
  mainImageUrl: string;
  additionalImageUrls: string;
};

type BCodeChange = {
  optionBarcodeNo: string;
  previousBarcode: string;
  currentBarcode: string;
  optionName: string;
};

function text(value: unknown) {
  return String(value ?? "").trim();
}

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};
}

function nonNegativeInteger(value: unknown) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.ceil(numeric));
}

function salePriceFromUnitCost(value: unknown) {
  return productLaunchSalePriceFromUnitCostKrw(value);
}

function normalizeBarcode(value: unknown) {
  return text(value).toUpperCase().replace(/\s+/g, "");
}

function normalizeOption(value: unknown, index: number): OrderOption {
  const row = record(value);
  return {
    ...row,
    id: text(row.id) || `option-${index + 1}`,
    optionName: text(row.optionName) || "옵션",
    saleOption: text(row.saleOption ?? row.value),
    chinaOption: text(row.chinaOption),
    barcode: normalizeBarcode(row.barcode),
    optionBarcodeNo: OPTION_BARCODE_PATTERN.test(text(row.optionBarcodeNo))
      ? text(row.optionBarcodeNo)
      : "",
    baseSalePriceKrw: roundUpProductLaunchPriceKrw(row.baseSalePriceKrw),
    unitCostKrw: nonNegativeInteger(row.unitCostKrw),
  };
}

function normalizeItem(value: unknown): EditorItem {
  const row = record(value);
  const asset = record(row.detailPageAsset);
  return {
    ...row,
    id: text(row.id),
    workBatch: text(row.workBatch),
    warehouseLocation: text(row.warehouseLocation),
    barcode: normalizeBarcode(row.barcode),
    modelNumber: text(row.modelNumber).toUpperCase(),
    productName: text(row.productName),
    shoplingCategory: text(row.shoplingCategory),
    selfCodeBase: text(row.selfCodeBase),
    notes: text(row.notes),
    requiredTitleKeywords: parseSeoRequiredKeywordList(row.requiredTitleKeywords, "title"),
    requiredSearchKeywords: parseSeoRequiredKeywordList(row.requiredSearchKeywords),
    orderOptions: Array.isArray(row.orderOptions)
      ? row.orderOptions.map(normalizeOption)
      : [],
    detailPageAsset: asset,
  };
}

function formFromItem(item: EditorItem): FormState {
  const asset = record(item.detailPageAsset);
  return {
    workBatch: item.workBatch,
    warehouseLocation: item.warehouseLocation,
    barcode: item.barcode,
    modelNumber: item.modelNumber,
    productName: item.productName,
    shoplingCategory: item.shoplingCategory,
    selfCodeBase: item.selfCodeBase,
    notes: item.notes,
    requiredTitleKeywords: item.requiredTitleKeywords.join(","),
    requiredSearchKeywords: item.requiredSearchKeywords.join(","),
    chinaLinkUsage: readChinaLinkUsage(item),
    detailHtml: String(asset.html ?? ""),
    mainImageUrl: text(asset.mainImageUrl),
    additionalImageUrls: Array.isArray(asset.additionalImageUrls)
      ? asset.additionalImageUrls.map(text).filter(Boolean).join("\n")
      : "",
  };
}

function splitLines(value: string, limit: number) {
  return value
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, limit);
}

function optionMatches(left: OrderOption, right: OrderOption, index: number, options: OrderOption[]) {
  return (
    options.find((entry) => left.id && entry.id === left.id) ||
    options.find((entry) => left.barcode && entry.barcode === left.barcode) ||
    options[index] ||
    right
  );
}

function verifySaved(expectedForm: FormState, expectedOptions: OrderOption[], actual: EditorItem) {
  const requiredKeywords = normalizeSeoRequiredKeywords({
    titleKeywords: expectedForm.requiredTitleKeywords,
    searchKeywords: expectedForm.requiredSearchKeywords,
  });
  const scalarPairs: Array<[string, string, string]> = [
    ["작업 묶음", expectedForm.workBatch.trim(), actual.workBatch],
    ["창고위치", expectedForm.warehouseLocation.trim(), actual.warehouseLocation],
    ["기준 바코드", normalizeBarcode(expectedForm.barcode), actual.barcode],
    ["모델번호", expectedForm.modelNumber.trim().toUpperCase(), actual.modelNumber],
    ["모델명", expectedForm.productName.trim(), actual.productName],
    ["샵플링 카테고리", expectedForm.shoplingCategory.trim(), actual.shoplingCategory],
    ["비고", expectedForm.notes.trim(), actual.notes],
    [
      "상품명 필수 키워드",
      requiredKeywords.titleKeywords.join(","),
      actual.requiredTitleKeywords.join(","),
    ],
    [
      "검색어 필수 키워드",
      requiredKeywords.searchKeywords.join(","),
      actual.requiredSearchKeywords.join(","),
    ],
  ];
  for (const [label, expected, saved] of scalarPairs) {
    if (expected !== saved) throw new Error(`${label} 저장 확인 실패`);
  }
  if (JSON.stringify(normalizeChinaLinkUsage(expectedForm.chinaLinkUsage)) !== JSON.stringify(readChinaLinkUsage(actual))) {
    throw new Error("중국 상품링크 저장 확인 실패");
  }

  if (expectedOptions.length !== actual.orderOptions.length) {
    throw new Error(`옵션 개수 저장 확인 실패 · 입력 ${expectedOptions.length} / 저장 ${actual.orderOptions.length}`);
  }
  expectedOptions.forEach((left, index) => {
    const fallback = actual.orderOptions[index] ?? normalizeOption({}, index);
    const right = optionMatches(left, fallback, index, actual.orderOptions);
    if (left.optionName !== right.optionName) throw new Error(`옵션 ${index + 1} 옵션명 저장 확인 실패`);
    if (left.saleOption !== right.saleOption) throw new Error(`옵션 ${index + 1} 옵션값 저장 확인 실패`);
    if (left.chinaOption !== right.chinaOption) throw new Error(`옵션 ${index + 1} 중국옵션 저장 확인 실패`);
    if (left.barcode !== right.barcode) throw new Error(`옵션 ${index + 1} B코드 저장 확인 실패`);
    if (left.baseSalePriceKrw !== right.baseSalePriceKrw) throw new Error(`옵션 ${index + 1} 기준판매가 저장 확인 실패`);
    if (formatDispatchParts(left.dispatchParts) !== formatDispatchParts(right.dispatchParts)) throw Error(`옵션 ${index + 1} 출고 구성 저장 확인 실패`);
    if (left.unitCostKrw !== right.unitCostKrw) throw new Error(`옵션 ${index + 1} 원가 저장 확인 실패`);
    if (left.optionBarcodeNo && left.optionBarcodeNo !== right.optionBarcodeNo) {
      throw new Error(`옵션 ${index + 1} 옵션바코드NO 저장 확인 실패`);
    }
  });
}

function existingBCodeChanges(item: EditorItem | null, nextOptions: OrderOption[]) {
  if (!item) return [] as BCodeChange[];
  const beforeByOptionBarcode = new Map(
    item.orderOptions
      .filter((option) => OPTION_BARCODE_PATTERN.test(option.optionBarcodeNo))
      .map((option) => [option.optionBarcodeNo, option] as const),
  );
  return nextOptions.flatMap((option) => {
    if (!OPTION_BARCODE_PATTERN.test(option.optionBarcodeNo)) return [];
    const before = beforeByOptionBarcode.get(option.optionBarcodeNo);
    if (!before || before.barcode === option.barcode) return [];
    return [{
      optionBarcodeNo: option.optionBarcodeNo,
      previousBarcode: before.barcode,
      currentBarcode: option.barcode,
      optionName: option.saleOption || option.optionName,
    }];
  });
}

function Field({
  label,
  value,
  onChange,
  readOnly = false,
  span = false,
}: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  span?: boolean;
}) {
  return (
    <label className={span ? "space-y-1 md:col-span-2" : "space-y-1"}>
      <span className="text-xs font-black text-slate-600">{label}</span>
      <input
        value={value}
        readOnly={readOnly}
        onChange={(event) => onChange?.(event.target.value)}
        className={`w-full rounded-xl border px-3 py-2.5 text-sm outline-none focus:border-blue-500 ${readOnly ? "border-slate-200 bg-slate-100 text-slate-500" : "border-slate-300 bg-white"}`}
      />
    </label>
  );
}

const CHINA_LINK_STYLES = {
  common: { icon: "🔗", panel: "border-sky-200 bg-sky-50/70", label: "text-sky-900", input: "border-sky-200 focus-visible:ring-sky-600" },
  purchase: { icon: "📦", panel: "border-amber-200 bg-amber-50/70", label: "text-amber-950", input: "border-amber-200 focus-visible:ring-amber-700" },
  detail: { icon: "🎨", panel: "border-violet-200 bg-violet-50/70", label: "text-violet-950", input: "border-violet-200 focus-visible:ring-violet-600" },
} as const;

function ChinaLinkField({
  role, label, value, onChange, disabled, placeholder, inputRef, onPromote,
}: {
  role: keyof typeof CHINA_LINK_STYLES;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  onPromote?: () => void;
  inputRef?: (input: HTMLInputElement | null) => void;
}) {
  const style = CHINA_LINK_STYLES[role];
  return (
    <div data-supplier-field>
    <label className="grid gap-1.5">
      <span className={`flex items-center gap-2 text-sm font-extrabold ${style.label}`}>
        <span aria-hidden="true">{style.icon}</span>
        {label}
      </span>
      <input
        ref={inputRef}
        type="text"
        inputMode="url"
        autoComplete="off"
        value={value}
        disabled={disabled}
        placeholder={placeholder ?? "https://detail.1688.com/offer/..."}
        onChange={(event) => onChange(event.target.value)}
        className={`min-w-0 w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 disabled:bg-slate-100 disabled:text-slate-600 ${style.input}`}
      />
    </label>
    {role !== "detail" && !disabled && <SupplierPurchaseNotice value={value} />}
    {onPromote && value.trim() && <button className="text-sm font-bold text-amber-900 underline" type="button" onClick={onPromote}>이 후보로 발주 링크 교체</button>}
    </div>
  );
}

function ChinaLinkFields({ value, onChange }: {
  value: ChinaLinkUsage;
  onChange: (value: ChinaLinkUsage) => void;
}) {
  const focusAlternate = useRef<number | null>(null);
  const split = Boolean(value.purchaseUrl.trim() || value.detailPageUrl.trim());
  const inheritsCommon = !split && value.commonUrl.trim() ? "공통 사용 링크 적용 중" : undefined;
  const purchaseRanksFull = value.purchaseAlternates.length >= MAX_CHINA_PRODUCT_LINKS - 1;
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="font-black">중국 상품링크</h2>
      <a className="text-sm text-blue-700 underline" href="/supplier-guard" target="_blank" rel="noreferrer">1688 주문불가 관리</a>
      <p className="mt-1 text-xs text-slate-500">발주와 상세페이지 제작에 같은 링크를 쓰려면 공통 사용 링크에 입력하세요.</p>
      <div className="mt-4 grid gap-3">
        <div className={`space-y-2 rounded-xl border p-3 ${CHINA_LINK_STYLES.common.panel}`}>
          <ChinaLinkField role="common" label="공통 사용 링크" value={value.commonUrl} disabled={split} onChange={(commonUrl) => onChange({ ...value, commonUrl })} />
          {split ? (
            <button type="button" className="rounded-lg border border-sky-300 bg-white px-3 py-1.5 text-xs font-bold text-sky-900 hover:bg-sky-100" onClick={() => onChange({ ...value, purchaseUrl: "", detailPageUrl: "" })}>
              공통 링크 다시 사용
            </button>
          ) : null}
        </div>
        <div className={`grid gap-3 rounded-xl border p-3 ${CHINA_LINK_STYLES.purchase.panel}`}>
          <ChinaLinkField role="purchase" label="발주용 링크 1순위" value={value.purchaseUrl} placeholder={inheritsCommon} onChange={(url) => onChange(setChinaLinkUsageInput(value, "purchaseUrl", url))} />
          {value.purchaseAlternates.map((url, index) => (
            <ChinaLinkField
              key={index}
              onPromote={() => onChange(replaceWithPurchaseAlternate(value, index))}
              role="purchase"
              label={`발주용 링크 ${index + 2}순위`}
              value={url}
              inputRef={(input) => {
                if (input && focusAlternate.current === index) {
                  focusAlternate.current = null;
                  input.focus();
                }
              }}
              onChange={(nextUrl) => onChange({
                ...value,
                purchaseAlternates: value.purchaseAlternates.map((current, i) => i === index ? nextUrl : current),
              })}
            />
          ))}
          <button
            type="button"
            disabled={purchaseRanksFull}
            className="inline-flex items-center gap-1.5 justify-self-start rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-bold text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-amber-700 disabled:cursor-not-allowed disabled:border-amber-200 disabled:bg-transparent disabled:text-amber-800/70"
            onClick={() => {
              focusAlternate.current = value.purchaseAlternates.length;
              onChange(addChinaPurchaseAlternate(value));
            }}
          >
            <span aria-hidden="true">＋</span>
            {purchaseRanksFull ? "발주용 링크 5순위까지 추가됨" : "발주용 링크 후순위 추가"}
          </button>
        </div>
        <div className={`rounded-xl border p-3 ${CHINA_LINK_STYLES.detail.panel}`}>
          <ChinaLinkField role="detail" label="상세페이지 제작용 링크" value={value.detailPageUrl} placeholder={inheritsCommon} onChange={(url) => onChange(setChinaLinkUsageInput(value, "detailPageUrl", url))} />
        </div>
      </div>
    </div>
  );
}

function KeywordField({
  label,
  value,
  onChange,
  help,
  count,
  limit,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  help: string;
  count: number;
  limit: number;
}) {
  return (
    <label className="space-y-1 md:col-span-2">
      <span className="flex items-center justify-between gap-3 text-xs font-black text-slate-700">
        <span>{label}</span>
        <span className={count > limit ? "text-rose-700" : "text-blue-700"}>{count}/{limit}개</span>
      </span>
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={2}
        placeholder="예: 무선게임패드, 블루투스컨트롤러"
        className="w-full rounded-xl border border-blue-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-blue-500"
      />
      <span className="block text-[11px] leading-5 text-slate-500">{help}</span>
    </label>
  );
}

export default function ProductLaunchStandaloneEditor({ itemId }: { itemId: string }) {
  const [item, setItem] = useState<EditorItem | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [options, setOptions] = useState<OrderOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [verifiedAt, setVerifiedAt] = useState("");
  const [physicalPlacementConfirmed, setPhysicalPlacementConfirmed] = useState(false);
  const [sourceEmptyConfirmed, setSourceEmptyConfirmed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ mode: "item", id: itemId });
      const body = await requestLaunchEditorJson<{ ok?: boolean; item?: unknown }>(`${ITEM_API}?${params.toString()}`);
      const next = normalizeItem(body.item);
      if (!next.id) throw new Error("상품을 불러오지 못했습니다.");
      setItem(next);
      setForm(formFromItem(next));
      setOptions(next.orderOptions);
      setPhysicalPlacementConfirmed(false);
      setSourceEmptyConfirmed(false);
      setVerifiedAt(new Date().toLocaleTimeString("ko-KR"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "상품을 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [itemId]);

  useEffect(() => {
    const timerId = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timerId);
  }, [load]);

  const updateForm = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
    setSuccess("");
  };

  const updateOption = (index: number, patch: Partial<OrderOption>) => {
    setOptions((current) => current.map((option, optionIndex) => (
      optionIndex === index ? { ...option, ...patch } : option
    )));
    setSuccess("");
  };

  const updateUnitCost = (index: number, value: unknown) => {
    const unitCostKrw = nonNegativeInteger(value);
    updateOption(index, {
      unitCostKrw,
      baseSalePriceKrw: salePriceFromUnitCost(unitCostKrw),
    });
  };

  const addOption = () => {
    setOptions((current) => [
      ...current,
      normalizeOption({ id: crypto.randomUUID(), optionName: "옵션", saleOption: "단품" }, current.length),
    ]);
    setSuccess("");
  };

  const canSave = Boolean(form && item && !saving && !loading && form.modelNumber.trim() && form.productName.trim());
  const requiredTitleKeywordCount = parseSeoRequiredKeywordList(form?.requiredTitleKeywords, "title").length;
  const requiredSearchKeywordCount = parseSeoRequiredKeywordList(form?.requiredSearchKeywords).length;
  const pricedOptionCount = useMemo(
    () => options.filter((option) => option.baseSalePriceKrw > 0 || option.unitCostKrw > 0).length,
    [options],
  );
  const bCodeChanges = useMemo(() => existingBCodeChanges(item, options), [item, options]);
  const bCodeChangeReady = bCodeChanges.length === 0 || (
    bCodeChanges.length === 1
    && B_CODE_PATTERN.test(bCodeChanges[0].currentBarcode)
    && physicalPlacementConfirmed
    && (!bCodeChanges[0].previousBarcode || sourceEmptyConfirmed)
  );

  const save = async () => {
    if (!form || !item || !canSave) return;
    let requiredKeywords;
    try {
      requiredKeywords = normalizeSeoRequiredKeywords({
        titleKeywords: form.requiredTitleKeywords,
        searchKeywords: form.requiredSearchKeywords,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "필수 키워드 입력을 확인해 주세요.");
      return;
    }
    if (bCodeChanges.length > 1) {
      setError("B코드는 샵플링 확인까지 한 옵션씩 순서대로 변경합니다. 한 옵션만 수정해 저장해 주세요.");
      return;
    }
    if (bCodeChanges.length === 1 && !B_CODE_PATTERN.test(bCodeChanges[0].currentBarcode)) {
      setError("새 B코드는 BAA1-1 형식으로 입력해 주세요. B코드는 비워 둘 수 없습니다.");
      return;
    }
    if (!bCodeChangeReady) {
      setError(bCodeChanges[0]?.previousBarcode
        ? "새 위치 적재와 기존 위치 비움을 모두 확인해야 B코드를 변경할 수 있습니다."
        : "새 위치에 실제로 적재했음을 확인해야 B코드를 배정할 수 있습니다.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccess("");
    let expectedOptions: OrderOption[];
    const bCodeChange = bCodeChanges[0];
    const existingAsset = record(item.detailPageAsset);
    let chinaLinks;
    try {
      expectedOptions = options.map((option, index) => {
        const row = normalizeOption(option, index);
        if (typeof row.dispatchInput === "string") {
          const parts = parseDispatchParts(row.dispatchInput);
          if (formatDispatchParts(row.dispatchParts) !== formatDispatchParts(parts)) delete row.dispatchSource;
          row.dispatchParts = parts;
          if (parts.length === 1 && parts[0].barcode === row.barcode) row.unitsPerOrder = parts[0].quantity;
          else delete row.unitsPerOrder;
          delete row.dispatchInput;
        }
        return row;
      });
      chinaLinks = chinaLinkUsagePatch(item, form.chinaLinkUsage);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "중국 상품링크를 확인하세요.");
      setSaving(false);
      return;
    }
    const patch = {
      workBatch: form.workBatch.trim(),
      warehouseLocation: form.warehouseLocation.trim(),
      barcode: normalizeBarcode(form.barcode),
      modelNumber: form.modelNumber.trim().toUpperCase(),
      productName: form.productName.trim(),
      shoplingCategory: form.shoplingCategory.trim(),
      selfCodeBase: form.selfCodeBase.trim(),
      notes: form.notes.trim(),
      requiredTitleKeywords: requiredKeywords.titleKeywords,
      requiredSearchKeywords: requiredKeywords.searchKeywords,
      orderOptions: expectedOptions,
      ...(JSON.stringify(chinaLinks.chinaLinkUsage) === JSON.stringify(readChinaLinkUsage(item)) ? {} : chinaLinks),
      detailPageAsset: {
        ...existingAsset,
        html: form.detailHtml,
        mainImageUrl: form.mainImageUrl.trim(),
        additionalImageUrls: splitLines(form.additionalImageUrls, 10),
      },
    };

    try {
      await checkNewPurchaseLinks(changedChinaPurchaseLinks(item, chinaLinks));
      await requestLaunchEditorJson<{ ok?: boolean }>(ITEM_API, {
        method: "PATCH",
        body: JSON.stringify({
          operation: "patch_item",
          itemId: item.id,
          patch,
          updatedBy: "상품상세 독립 편집기",
          bCodeChange: bCodeChange ? {
            requestId: crypto.randomUUID(),
            optionBarcodeNo: bCodeChange.optionBarcodeNo,
            previousBarcode: bCodeChange.previousBarcode,
            currentBarcode: bCodeChange.currentBarcode,
            modelNumber: form.modelNumber.trim().toUpperCase(),
            optionName: bCodeChange.optionName,
            physicalPlacementConfirmed: true,
            releaseSource: Boolean(bCodeChange.previousBarcode),
            sourceEmptyConfirmed: bCodeChange.previousBarcode ? sourceEmptyConfirmed : false,
          } : null,
        }),
      });

      const params = new URLSearchParams({ mode: "item", id: item.id });
      const verifyBody = await requestLaunchEditorJson<{ ok?: boolean; item?: unknown }>(`${ITEM_API}?${params.toString()}`);
      const saved = normalizeItem(verifyBody.item);
      verifySaved(form, expectedOptions, saved);
      setItem(saved);
      setForm(formFromItem(saved));
      setOptions(saved.orderOptions);
      setPhysicalPlacementConfirmed(false);
      setSourceEmptyConfirmed(false);
      setVerifiedAt(new Date().toLocaleTimeString("ko-KR"));
      setSuccess(
        pricedOptionCount
          ? `저장 완료 · 기준판매가/원가 ${pricedOptionCount}개 옵션 서버 반영 확인`
          : "저장 완료 · 서버 재조회 확인",
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  };

  if (loading && !form) {
    return (
      <main className="mx-auto max-w-7xl px-5 py-10">
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center font-bold text-slate-500 shadow-sm">
          상품 1건만 불러오는 중…
        </div>
      </main>
    );
  }

  if (!form || !item) {
    return (
      <main className="mx-auto max-w-4xl px-5 py-10">
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-900">
          <h1 className="font-black">상품상세 편집기를 열지 못했습니다.</h1>
          <p className="mt-2 text-sm">{error || "상품을 다시 선택해 주세요."}</p>
          <button onClick={() => void load()} className="mt-4 rounded-xl bg-rose-700 px-4 py-2 text-sm font-black text-white">다시 불러오기</button>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1500px] space-y-5 px-5 py-6 pb-28 text-slate-900">
      <header className="sticky top-0 z-40 rounded-2xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="text-xs font-black uppercase tracking-[0.15em] text-blue-700">COMMERCE OS · ISOLATED ITEM EDITOR</div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-black">{form.modelNumber || "모델번호 없음"}</h1>
              <span className="text-sm font-semibold text-slate-500">{form.productName}</span>
              <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-black text-emerald-700">단건 독립 저장</span>
              <span className="rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-black text-blue-700">원가 × 2 후 10원 올림</span>
            </div>
            <p className="mt-1 text-xs text-slate-500">목록/SEO/Shopling 로딩과 분리 · 마지막 서버 확인 {verifiedAt || "-"}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/product-launch-tracker" className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-black">목록으로</Link>
            <Link href={`/product-launch-tracker?detailPageItem=${encodeURIComponent(item.id)}`} className="rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-black text-slate-600">기존 상세화면</Link>
            <button type="button" onClick={() => void load()} disabled={saving} className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-black text-blue-800 disabled:opacity-40">서버 다시 읽기</button>
            <button type="button" onClick={() => void save()} disabled={!canSave || !bCodeChangeReady || bCodeChanges.length > 1} className="rounded-xl bg-blue-700 px-6 py-2 text-sm font-black text-white shadow disabled:opacity-40">
              {saving ? "저장·검증 중…" : "저장"}
            </button>
          </div>
        </div>
        {success ? (
          <div className="mt-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-center text-sm font-black text-emerald-900 shadow-sm">
            ✓ {success}
          </div>
        ) : null}
        {error ? (
          <div className="mt-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-black text-rose-900">
            저장/조회 실패 · {error}
          </div>
        ) : null}
      </header>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-black">상품 기본정보</h2>
        <p className="mt-1 text-xs text-slate-500">이 화면은 상품 1건만 읽고 저장합니다.</p>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Field label="작업 묶음" value={form.workBatch} onChange={(value) => updateForm("workBatch", value)} />
          <Field label="창고위치" value={form.warehouseLocation} onChange={(value) => updateForm("warehouseLocation", value)} />
          <Field label="기준 바코드" value={form.barcode} onChange={(value) => updateForm("barcode", value)} />
          <Field label="모델번호" value={form.modelNumber} onChange={(value) => updateForm("modelNumber", value)} />
          <Field label="모델명" value={form.productName} onChange={(value) => updateForm("productName", value)} span />
          <Field label="샵플링 표준 카테고리" value={form.shoplingCategory} onChange={(value) => updateForm("shoplingCategory", value)} span />
          <Field label="자사상품 기본코드" value={form.selfCodeBase} readOnly />
          <div className="rounded-2xl border border-blue-200 bg-blue-50/50 p-4 md:col-span-2">
            <div className="mb-3">
              <h3 className="text-sm font-black text-blue-950">SEO 필수 포함 키워드</h3>
              <p className="mt-1 text-xs leading-5 text-blue-900/70">콤마로 구분해 입력합니다. 새 SEO 대량등록과 물갈이 재등록의 새 RUN에 함께 적용됩니다.</p>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <KeywordField
                label="상품명 필수 포함 키워드"
                value={form.requiredTitleKeywords}
                onChange={(value) => updateForm("requiredTitleKeywords", compactSeoRequiredTitleInput(value))}
                count={requiredTitleKeywordCount}
                limit={SEO_REQUIRED_TITLE_KEYWORD_LIMIT}
                help="키워드 내부 공백은 자동 제거 · 1~2개는 가능한 많은 쇼핑몰에 반영 · 확장 시드로 사용"
              />
              <KeywordField
                label="검색어 필수 포함 키워드"
                value={form.requiredSearchKeywords}
                onChange={(value) => updateForm("requiredSearchKeywords", value)}
                count={requiredSearchKeywordCount}
                limit={SEO_REQUIRED_SEARCH_KEYWORD_LIMIT}
                help="키워드 내부 공백 허용 · 모든 쇼핑몰의 공통 검색어 10개 안에 우선 반영"
              />
            </div>
          </div>
          <label className="space-y-1 md:col-span-2">
            <span className="text-xs font-black text-slate-600">비고·보류 사유</span>
            <textarea value={form.notes} onChange={(event) => updateForm("notes", event.target.value)} rows={3} className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm outline-none focus:border-blue-500" />
          </label>
        </div>
      </section>

      <section className="rounded-2xl border border-blue-200 bg-blue-50/40 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-black">옵션 · 기준판매가 · 원가</h2>
            <p className="mt-1 text-xs text-slate-500">원가를 입력하거나 수정하면 기준판매가는 원가 × 2 후 10원 단위로 올림됩니다. 직접 입력한 가격도 저장할 때 같은 기준이 적용됩니다.</p>
            <p className="mt-1 text-xs text-slate-500">이 표의 값이 저장 요청의 직접 원천입니다. 저장 후 서버값을 다시 읽어 일치해야 성공 처리합니다.</p>
          </div>
          <button type="button" onClick={addOption} className="rounded-xl border border-blue-300 bg-white px-4 py-2 text-sm font-black text-blue-800">+ 옵션 추가</button>
        </div>
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="min-w-[1100px] w-full text-sm">
            <thead className="bg-slate-100 text-xs text-slate-600">
              <tr>
                <th className="px-3 py-2 text-left">옵션명</th>
                <th className="px-3 py-2 text-left">옵션값</th>
                <th className="px-3 py-2 text-left">중국옵션</th>
                <th className="px-3 py-2 text-left">B코드</th>
                <th className="px-3 py-2 text-left">주문 1개당 출고 B코드 × 수량</th>
                <th className="px-3 py-2 text-left">옵션바코드NO</th>
                <th className="px-3 py-2 text-left">기준판매가</th>
                <th className="px-3 py-2 text-left">원가</th>
                <th className="w-16 px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {options.map((option, index) => (
                <tr key={option.id || index} className="border-t border-slate-100">
                  <td className="p-2"><input value={option.optionName} onChange={(event) => updateOption(index, { optionName: event.target.value })} className="w-full rounded-lg border border-slate-200 px-2 py-2" /></td>
                  <td className="p-2"><input value={option.saleOption} onChange={(event) => updateOption(index, { saleOption: event.target.value })} className="w-full rounded-lg border border-slate-200 px-2 py-2" /></td>
                  <td className="p-2"><input value={option.chinaOption} onChange={(event) => updateOption(index, { chinaOption: event.target.value })} className="w-full rounded-lg border border-slate-200 px-2 py-2" /></td>
                  <td className="p-2"><input value={option.barcode} onChange={(event) => updateOption(index, { barcode: normalizeBarcode(event.target.value) })} className="w-full rounded-lg border border-slate-200 px-2 py-2 font-mono" /></td>
                  <td className="p-2"><input aria-label={option.saleOption + " 출고 구성"} value={String(option.dispatchInput ?? formatDispatchParts(option.dispatchParts))} placeholder="예: BAA1-1 × 2 + BAA1-2 × 1" onChange={event => updateOption(index, { dispatchInput: event.target.value })} className="min-w-52 rounded-lg border border-slate-200 px-2 py-2" /></td>
                  <td className="p-2"><input value={option.optionBarcodeNo || "저장 시 자동발급"} readOnly className="w-full rounded-lg border border-slate-200 bg-slate-100 px-2 py-2 font-mono text-slate-500" /></td>
                  <td className="p-2"><input type="number" min={0} step={1} value={option.baseSalePriceKrw || ""} onChange={(event) => updateOption(index, { baseSalePriceKrw: nonNegativeInteger(event.target.value) })} className="w-full rounded-lg border border-blue-300 bg-blue-50 px-2 py-2 text-right font-black" /></td>
                  <td className="p-2"><input type="number" min={0} step={1} value={option.unitCostKrw || ""} onChange={(event) => updateUnitCost(index, event.target.value)} className="w-full rounded-lg border border-emerald-300 bg-emerald-50 px-2 py-2 text-right font-black" /></td>
                  <td className="p-2 text-center"><button type="button" onClick={() => { setOptions((current) => current.filter((_, i) => i !== index)); setSuccess(""); }} className="rounded-lg bg-rose-50 px-2 py-2 text-xs font-black text-rose-700">삭제</button></td>
                </tr>
              ))}
              {!options.length ? (
                <tr><td colSpan={8} className="p-8 text-center text-sm font-bold text-slate-400">옵션이 없습니다. 옵션 추가를 눌러 직접 입력할 수 있습니다.</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {bCodeChanges.length ? (
          <div className={`mt-4 rounded-xl border p-4 ${bCodeChanges.length === 1 ? "border-amber-300 bg-amber-50" : "border-rose-300 bg-rose-50"}`}>
            <div className="text-sm font-black text-slate-900">B코드 안전 변경</div>
            {bCodeChanges.length === 1 ? (
              <>
                <p className="mt-1 text-xs font-semibold text-slate-700">
                  옵션바코드NO {bCodeChanges[0].optionBarcodeNo} · {bCodeChanges[0].previousBarcode || "미배정"} → {bCodeChanges[0].currentBarcode || "비어 있음"}
                </p>
                <p className="mt-1 text-xs text-slate-600">저장 시 상품마스터·창고지도·샵플링을 먼저 변경하고, 샵플링 재조회가 일치한 경우에만 이 화면에 반영합니다.</p>
                <label className="mt-3 flex items-start gap-2 text-sm font-bold text-slate-800">
                  <input type="checkbox" checked={physicalPlacementConfirmed} onChange={(event) => setPhysicalPlacementConfirmed(event.target.checked)} className="mt-0.5 h-4 w-4" />
                  새 B코드 위치에 해당 상품이 실제로 적재되어 있습니다.
                </label>
                {bCodeChanges[0].previousBarcode ? (
                  <label className="mt-2 flex items-start gap-2 text-sm font-bold text-slate-800">
                    <input type="checkbox" checked={sourceEmptyConfirmed} onChange={(event) => setSourceEmptyConfirmed(event.target.checked)} className="mt-0.5 h-4 w-4" />
                    기존 B코드 위치는 비어 있으며 이전 위치를 해제해도 됩니다.
                  </label>
                ) : null}
              </>
            ) : (
              <p className="mt-1 text-sm font-bold text-rose-800">한 번에 여러 B코드를 바꿀 수 없습니다. 한 옵션씩 저장해 샵플링 확인을 완료해 주세요.</p>
            )}
          </div>
        ) : null}
      </section>

      <section className="rounded-2xl bg-slate-900 px-5 pb-4 pt-1">
        <FixedSellingCostPanel key={item.id + String(item.updatedAt ?? "")} itemId={item.id} />
      </section>

      <section className="grid gap-5 xl:grid-cols-2">
        <ChinaLinkFields value={form.chinaLinkUsage} onChange={(value) => updateForm("chinaLinkUsage", value)} />
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="font-black">상세페이지 이미지</h2>
          <div className="mt-4">
            <Field label="상세페이지 이미지 URL" value={text(item.detailPageAsset.detailImageUrl)} readOnly />
          </div>
          <label className="mt-4 block space-y-1">
            <span className="text-xs font-black text-slate-600">대표이미지 URL</span>
            <input value={form.mainImageUrl} onChange={(event) => updateForm("mainImageUrl", event.target.value)} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
          </label>
          <label className="mt-3 block space-y-1">
            <span className="text-xs font-black text-slate-600">부가이미지 URL · 최대 10개</span>
            <textarea value={form.additionalImageUrls} onChange={(event) => updateForm("additionalImageUrls", event.target.value)} rows={5} className="w-full rounded-xl border border-slate-300 p-3 text-sm" />
          </label>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-black">상세페이지 HTML</h2>
        <textarea value={form.detailHtml} onChange={(event) => updateForm("detailHtml", event.target.value)} rows={10} className="mt-4 w-full rounded-xl border border-slate-300 p-3 font-mono text-xs outline-none focus:border-blue-500" />
      </section>

      <div className="fixed bottom-5 right-5 z-50 flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3 shadow-2xl">
        <span className="hidden text-xs font-bold text-slate-500 md:inline">상품 1건만 저장 · 서버 재조회 검증</span>
        <button type="button" onClick={() => void save()} disabled={!canSave || !bCodeChangeReady || bCodeChanges.length > 1} className="rounded-xl bg-blue-700 px-7 py-3 text-sm font-black text-white disabled:opacity-40">
          {saving ? "저장·검증 중…" : "저장"}
        </button>
      </div>
    </main>
  );
}
