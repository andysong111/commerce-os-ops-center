"use client";

import { checkNewPurchaseLinks, SupplierPurchaseNotice } from "@/components/SupplierPurchaseNotice";
import { expand1688ProductNumber } from "../../../public/product-launch-tracker-app/lib/supplier-identity.mjs";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  legacyManualSourcingDraftStorageKeys,
  MANUAL_SOURCING_BULK_ADD_EVENT,
  MANUAL_SOURCING_DRAFT_COMMITTED_EVENT,
  manualSourcingDraftStorageKey,
} from "@/lib/manualSourcingDraftStorage";
import {
  mergeManualSourcingCandidatePresets,
  type ManualSourcingCandidatePreset,
} from "@/lib/manualSourcingCandidatePresets";

type StorageSize = "" | "S" | "L";
type ResultCandidate = { conceptId?: string; saleOption?: string; chinaOption?: string; storageSize?: "S" | "L" };
type Result = { ok?: boolean; code?: string; message?: string; productName?: string; candidates?: ResultCandidate[] };
type VariantDraft = { id: string; saleOption: string; chinaOption: string; storageSize: StorageSize; unitPriceCny: string; moq: string };
type ProductDraft = { id: string; sourceUrl: string; productName: string; supplierName: string; variants: VariantDraft[]; error: string };
type StagedCandidate = { conceptId: string; productName: string; saleOption: string; chinaOption: string; storageSize: "S" | "L" };
type Props = {
  embedded?: boolean;
  formId?: string;
  calculationFormId?: string;
  stagedHint?: string;
  initialProducts?: ManualSourcingCandidatePreset[];
};

const MAX_STORED_PRODUCTS = 30;
const MAX_STORED_VARIANTS = 30;
const MAX_PARALLEL_PRODUCT_SAVES = 4;

const normalizeOption = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLocaleLowerCase("ko-KR");
const optionalNumber = (value: string) => value.trim() ? Number(value.trim()) : null;
const emptyVariant = (id: string): VariantDraft => ({
  id,
  saleOption: "",
  chinaOption: "",
  storageSize: "",
  unitPriceCny: "",
  moq: "",
});
const emptyProduct = (id: string, variantId: string): ProductDraft => ({
  id,
  sourceUrl: "",
  productName: "",
  supplierName: "",
  variants: [emptyVariant(variantId)],
  error: "",
});

function productsFromPresets(presets: ManualSourcingCandidatePreset[]): ProductDraft[] {
  return presets.map((product, productIndex) => ({
    id: `manual-preset-product-${productIndex}-${product.sourceUrl}`,
    sourceUrl: product.sourceUrl,
    productName: product.productName,
    supplierName: product.supplierName,
    variants: product.variants.map((variant, variantIndex) => ({
      id: `manual-preset-variant-${productIndex}-${variantIndex}-${variant.chinaOption}`,
      saleOption: variant.saleOption,
      chinaOption: variant.chinaOption,
      storageSize: variant.storageSize,
      unitPriceCny: variant.unitPriceCny == null ? "" : String(variant.unitPriceCny),
      moq: variant.moq == null ? "" : String(variant.moq),
    })),
    error: "",
  }));
}

function productDraftsAsPresets(drafts: ProductDraft[]): ManualSourcingCandidatePreset[] {
  return drafts
    .filter((product) => product.sourceUrl || product.productName || product.variants.some((variant) => variant.saleOption || variant.chinaOption))
    .map((product) => ({
      sourceUrl: product.sourceUrl,
      productName: product.productName,
      supplierName: product.supplierName,
      variants: product.variants.map((variant) => ({
        saleOption: variant.saleOption,
        chinaOption: variant.chinaOption,
        storageSize: variant.storageSize,
        unitPriceCny: optionalNumber(variant.unitPriceCny),
        moq: optionalNumber(variant.moq),
      })),
    }));
}

function hasProductDraftInput(product: ProductDraft) {
  return Boolean(
    product.sourceUrl || product.productName || product.supplierName || product.error ||
    product.variants.some((variant) => (
      variant.saleOption || variant.chinaOption || variant.storageSize || variant.unitPriceCny || variant.moq
    )),
  );
}

function productDraftMatchesPreset(product: ProductDraft, preset: ManualSourcingCandidatePreset) {
  if (
    product.sourceUrl !== preset.sourceUrl ||
    product.productName !== preset.productName ||
    product.supplierName !== preset.supplierName ||
    product.variants.length !== preset.variants.length
  ) return false;
  return product.variants.every((variant, index) => {
    const expected = preset.variants[index];
    return variant.saleOption === expected.saleOption &&
      variant.chinaOption === expected.chinaOption &&
      variant.storageSize === expected.storageSize &&
      optionalNumber(variant.unitPriceCny) === expected.unitPriceCny &&
      optionalNumber(variant.moq) === expected.moq;
  });
}

function presetIsFullyStaged(preset: ManualSourcingCandidatePreset, stagedCandidates: StagedCandidate[]) {
  return preset.variants.every((variant) => stagedCandidates.some((candidate) => (
    normalizeOption(candidate.productName) === normalizeOption(preset.productName) &&
    normalizeOption(candidate.saleOption) === normalizeOption(variant.saleOption) &&
    normalizeOption(candidate.chinaOption) === normalizeOption(variant.chinaOption) &&
    candidate.storageSize === variant.storageSize
  )));
}

function mergeProducts(
  current: ProductDraft[],
  additions: ManualSourcingCandidatePreset[],
  options: { preferAdditionFields?: boolean } = {},
) {
  return productsFromPresets(
    mergeManualSourcingCandidatePresets(productDraftsAsPresets(current), additions, options),
  );
}

function storedText(value: unknown, maxLength: number) {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

function hasManualDraftContent(products: ProductDraft[], stagedCandidates: StagedCandidate[]) {
  if (stagedCandidates.length || products.length > 1 || products.some((product) => product.variants.length > 1)) return true;
  return products.some(hasProductDraftInput);
}

export function ManualProductIntakeForm({
  embedded = false,
  formId,
  calculationFormId,
  stagedHint,
  initialProducts = [],
}: Props) {
  const productSequence = useRef(1);
  const variantSequence = useRef(1);
  const storageKey = useRef("");
  const pendingLegacyStorageKeys = useRef<string[]>([]);
  const initialProductsRef = useRef(initialProducts);
  const makeVariant = (): VariantDraft => emptyVariant(`manual-variant-${variantSequence.current++}`);
  const makeProduct = (): ProductDraft => emptyProduct(
    `manual-product-${productSequence.current++}`,
    `manual-variant-${variantSequence.current++}`,
  );

  const [busy, setBusy] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [products, setProducts] = useState<ProductDraft[]>(() => {
    const seeded = productsFromPresets(initialProducts);
    return seeded.length ? seeded : [emptyProduct("manual-product-0", "manual-variant-0")];
  });
  const [stagedCandidates, setStagedCandidates] = useState<StagedCandidate[]>([]);
  const inputProducts = products.filter(hasProductDraftInput);
  const inputOptionCount = inputProducts.reduce((sum, product) => sum + product.variants.length, 0);

  useEffect(() => {
    const key = manualSourcingDraftStorageKey(window.location.pathname, window.location.search, formId);
    storageKey.current = key;
    try {
      const canonicalRaw = window.localStorage.getItem(key);
      const legacyKeys = canonicalRaw
        ? []
        : legacyManualSourcingDraftStorageKeys(
            window.localStorage,
            window.location.pathname,
            window.location.search,
            formId,
          );
      const storedSnapshots = [
        ...(canonicalRaw ? [{ key, raw: canonicalRaw, version: 2 }] : []),
        ...legacyKeys.flatMap((legacyKey) => {
          const raw = window.localStorage.getItem(legacyKey);
          return raw ? [{ key: legacyKey, raw, version: 1 }] : [];
        }),
      ].flatMap((stored) => {
        try {
          const saved = JSON.parse(stored.raw) as {
            version?: unknown;
            products?: unknown;
            stagedCandidates?: unknown;
            savedAt?: unknown;
          };
          return saved.version === stored.version ? [{ ...stored, saved }] : [];
        } catch {
          return [];
        }
      });
      if (!storedSnapshots.length) return;

      const primary = [...storedSnapshots].sort((left, right) => {
        const leftProducts = Array.isArray(left.saved.products) ? left.saved.products.length : 0;
        const rightProducts = Array.isArray(right.saved.products) ? right.saved.products.length : 0;
        const leftOptions = Array.isArray(left.saved.products)
          ? left.saved.products.reduce((sum, product) => sum + (
              product && typeof product === "object" && Array.isArray((product as Record<string, unknown>).variants)
                ? ((product as Record<string, unknown>).variants as unknown[]).length
                : 0
            ), 0)
          : 0;
        const rightOptions = Array.isArray(right.saved.products)
          ? right.saved.products.reduce((sum, product) => sum + (
              product && typeof product === "object" && Array.isArray((product as Record<string, unknown>).variants)
                ? ((product as Record<string, unknown>).variants as unknown[]).length
                : 0
            ), 0)
          : 0;
        const leftStaged = Array.isArray(left.saved.stagedCandidates) ? left.saved.stagedCandidates.length : 0;
        const rightStaged = Array.isArray(right.saved.stagedCandidates) ? right.saved.stagedCandidates.length : 0;
        const contentDifference = (rightStaged * 1_000 + rightOptions * 10 + rightProducts)
          - (leftStaged * 1_000 + leftOptions * 10 + leftProducts);
        if (contentDifference) return contentDifference;
        return String(right.saved.savedAt || "").localeCompare(String(left.saved.savedAt || ""));
      })[0];
      const saved = primary.saved;

      const restoredProducts = (Array.isArray(saved.products) ? saved.products : [])
        .slice(0, MAX_STORED_PRODUCTS)
        .map((rawProduct) => {
          const product = rawProduct && typeof rawProduct === "object" ? rawProduct as Record<string, unknown> : {};
          const restoredVariants = (Array.isArray(product.variants) ? product.variants : [])
            .slice(0, MAX_STORED_VARIANTS)
            .map((rawVariant) => {
              const variant = rawVariant && typeof rawVariant === "object" ? rawVariant as Record<string, unknown> : {};
              const rawStorageSize = storedText(variant.storageSize, 1);
              return {
                id: `manual-variant-${variantSequence.current++}`,
                saleOption: storedText(variant.saleOption, 200),
                chinaOption: storedText(variant.chinaOption, 300),
                storageSize: rawStorageSize === "S" || rawStorageSize === "L" ? rawStorageSize : "" as StorageSize,
                unitPriceCny: storedText(variant.unitPriceCny, 30),
                moq: storedText(variant.moq, 30),
              } satisfies VariantDraft;
            });
          return {
            id: `manual-product-${productSequence.current++}`,
            sourceUrl: storedText(product.sourceUrl, 2_000),
            productName: storedText(product.productName, 240),
            supplierName: storedText(product.supplierName, 200),
            variants: restoredVariants.length ? restoredVariants : [emptyVariant(`manual-variant-${variantSequence.current++}`)],
            error: storedText(product.error, 500),
          } satisfies ProductDraft;
        });
      const restoredStagedById = new Map<string, StagedCandidate>();
      storedSnapshots.flatMap((stored) => (
        Array.isArray(stored.saved.stagedCandidates) ? stored.saved.stagedCandidates : []
      ))
        .slice(0, MAX_STORED_PRODUCTS * MAX_STORED_VARIANTS)
        .forEach((rawCandidate) => {
          const candidate = rawCandidate && typeof rawCandidate === "object" ? rawCandidate as Record<string, unknown> : {};
          const conceptId = storedText(candidate.conceptId, 100).trim();
          const rawStorageSize = storedText(candidate.storageSize, 1);
          if (!conceptId || (rawStorageSize !== "S" && rawStorageSize !== "L")) return;
          restoredStagedById.set(conceptId, {
            conceptId,
            productName: storedText(candidate.productName, 240),
            saleOption: storedText(candidate.saleOption, 200),
            chinaOption: storedText(candidate.chinaOption, 300),
            storageSize: rawStorageSize,
          });
        });
      const restoredStaged = [...restoredStagedById.values()];
      const pendingRestoredProducts = restoredStaged.length
        ? restoredProducts.filter((product) => !initialProductsRef.current.some((preset) => (
          productDraftMatchesPreset(product, preset) && presetIsFullyStaged(preset, restoredStaged)
        )))
        : restoredProducts;
      if (restoredStaged.length) {
        setProducts(pendingRestoredProducts.some(hasProductDraftInput) ? pendingRestoredProducts : [makeProduct()]);
      } else if (restoredProducts.length || initialProductsRef.current.length) {
        setProducts(mergeProducts(restoredProducts, initialProductsRef.current, { preferAdditionFields: true }));
      }
      if (restoredStaged.length) setStagedCandidates(restoredStaged);
      pendingLegacyStorageKeys.current = legacyKeys;
      if (restoredProducts.length || restoredStaged.length) {
        const pendingOptionCount = pendingRestoredProducts.filter(hasProductDraftInput)
          .reduce((sum, product) => sum + product.variants.length, 0);
        setNotice(`임시저장 복원 · 발주안 계산 준비 ${restoredStaged.length}개 옵션${pendingOptionCount ? ` · 새 입력 ${pendingOptionCount}개` : ""}`);
      }
    } catch {
      window.localStorage.removeItem(key);
    } finally {
      setStorageReady(true);
    }
  }, [formId]);

  useEffect(() => {
    function addBulkCandidates(event: Event) {
      const detail = (event as CustomEvent<{ candidates?: ManualSourcingCandidatePreset[] }>).detail;
      const additions = Array.isArray(detail?.candidates) ? detail.candidates : [];
      if (!additions.length) return;
      setProducts((current) => mergeProducts(current, additions));
      const addedOptions = additions.reduce((sum, product) => sum + product.variants.length, 0);
      setFailed(false);
      setNotice(`소싱 후보 ${addedOptions}개를 발주안 검토목록에 담았습니다. 수납 위치와 현재 단가·MOQ를 확인한 뒤 후보 목록에 추가하세요.`);
    }
    window.addEventListener(MANUAL_SOURCING_BULK_ADD_EVENT, addBulkCandidates);
    return () => window.removeEventListener(MANUAL_SOURCING_BULK_ADD_EVENT, addBulkCandidates);
  }, []);

  useEffect(() => {
    if (!storageReady || !storageKey.current) return;
    try {
      if (!hasManualDraftContent(products, stagedCandidates)) {
        window.localStorage.removeItem(storageKey.current);
        return;
      }
      window.localStorage.setItem(storageKey.current, JSON.stringify({
        version: 2,
        products,
        stagedCandidates,
        savedAt: new Date().toISOString(),
      }));
      pendingLegacyStorageKeys.current.forEach((key) => window.localStorage.removeItem(key));
      pendingLegacyStorageKeys.current = [];
    } catch {
      // The form remains usable even when browser storage is unavailable or full.
    }
  }, [products, stagedCandidates, storageReady]);

  useEffect(() => {
    function clearCommittedDraft() {
      if (storageKey.current) window.localStorage.removeItem(storageKey.current);
      pendingLegacyStorageKeys.current.forEach((key) => window.localStorage.removeItem(key));
      pendingLegacyStorageKeys.current = [];
      setProducts([makeProduct()]);
      setStagedCandidates([]);
      setFailed(false);
      setNotice("발주차시 초안 저장 완료 · 임시저장을 정리했습니다.");
    }
    window.addEventListener(MANUAL_SOURCING_DRAFT_COMMITTED_EVENT, clearCommittedDraft);
    return () => window.removeEventListener(MANUAL_SOURCING_DRAFT_COMMITTED_EVENT, clearCommittedDraft);
  }, []);

  function resetNotice() { setNotice(""); setFailed(false); }
  function addProduct() { setProducts((current) => [...current, makeProduct()]); resetNotice(); }
  function removeProduct(productId: string) { setProducts((current) => current.filter((product) => product.id !== productId)); resetNotice(); }
  function updateProduct(productId: string, key: "sourceUrl" | "productName" | "supplierName", value: string) {
    setProducts((current) => current.map((product) => product.id === productId ? { ...product, [key]: value, error: "" } : product));
  }
  function addVariant(productId: string) {
    setProducts((current) => current.map((product) => product.id === productId
      ? { ...product, variants: [...product.variants, makeVariant()], error: "" }
      : product));
    resetNotice();
  }
  function removeVariant(productId: string, variantId: string) {
    setProducts((current) => current.map((product) => product.id === productId
      ? { ...product, variants: product.variants.filter((variant) => variant.id !== variantId), error: "" }
      : product));
    resetNotice();
  }
  function updateVariant(productId: string, variantId: string, key: keyof Omit<VariantDraft, "id">, value: string) {
    setProducts((current) => current.map((product) => product.id === productId ? {
      ...product,
      error: "",
      variants: product.variants.map((variant) => variant.id === variantId ? { ...variant, [key]: value } : variant),
    } : product));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitted = products.map((product) => ({ ...product, sourceUrl: expand1688ProductNumber(product.sourceUrl), variants: product.variants.map((variant) => ({ ...variant })), error: "" }));
    const validated = submitted.map((product) => {
      const keys = product.variants.map((variant) => normalizeOption(variant.chinaOption || variant.saleOption));
      return new Set(keys).size !== keys.length
        ? { ...product, error: "같은 상품 안에 중복된 옵션이 있습니다. 중국 옵션명을 서로 다르게 입력하세요." }
        : product;
    });
    if (validated.some((product) => product.error)) {
      setProducts(validated); setFailed(true); setNotice("중복 옵션을 확인한 뒤 다시 저장하세요."); return;
    }

    setBusy(true); setNotice(""); setFailed(false);
    const failedProducts: ProductDraft[] = [];
    const staged = new Map<string, StagedCandidate>();
    let completedProducts = 0, completedOptions = 0;
    const outcomes = new Array<{ product: ProductDraft; result: Result | null; error: string }>(submitted.length);
    let cursor = 0;
    let finished = 0;
    await Promise.all(Array.from(
      { length: Math.min(MAX_PARALLEL_PRODUCT_SAVES, submitted.length) },
      async () => {
        while (cursor < submitted.length) {
          const index = cursor++;
          const product = submitted[index];
          try {
            await checkNewPurchaseLinks([product.sourceUrl]);
            const response = await fetch("/api/sourcing-center/manual-product", {
              method: "POST",
              headers: { "content-type": "application/json", accept: "application/json" },
              body: JSON.stringify({
                sourceUrl: product.sourceUrl,
                productName: product.productName,
                supplierName: product.supplierName,
                variants: product.variants.map((variant) => ({
                  saleOption: variant.saleOption,
                  chinaOption: variant.chinaOption,
                  storageSize: variant.storageSize,
                  unitPriceCny: optionalNumber(variant.unitPriceCny),
                  moq: optionalNumber(variant.moq),
                })),
              }),
            });
            const result = await response.json().catch(() => ({})) as Result;
            const invalid = !response.ok || !result.ok || !Array.isArray(result.candidates) || result.candidates.length !== product.variants.length;
            outcomes[index] = {
              product,
              result: invalid ? null : result,
              error: invalid ? result.message || `후보 저장 실패 · ${result.code || response.status}` : "",
            };
          } catch (error) {
            outcomes[index] = {
              product,
              result: null,
              error: error instanceof Error ? error.message : "소싱엔진에 연결하지 못했습니다. 주문이나 결제는 실행되지 않았습니다.",
            };
          } finally {
            finished += 1;
            setNotice(`상품 ${finished}/${submitted.length} 저장 완료 · 나머지 처리 중...`);
          }
        }
      },
    ));
    outcomes.forEach(({ product, result, error }) => {
      if (!result || !Array.isArray(result.candidates)) {
        failedProducts.push({ ...product, error });
        return;
      }
      completedProducts += 1;
      completedOptions += result.candidates.length;
      result.candidates.forEach((candidate, candidateIndex) => {
        const conceptId = String(candidate.conceptId ?? "").trim();
        const variant = product.variants[candidateIndex];
        if (!calculationFormId || !conceptId) return;
        staged.set(conceptId, {
          conceptId,
          productName: result.productName || product.productName || "신규상품",
          saleOption: candidate.saleOption || variant.saleOption,
          chinaOption: candidate.chinaOption || variant.chinaOption,
          storageSize: candidate.storageSize || variant.storageSize as "S" | "L",
        });
      });
    });
    if (staged.size) setStagedCandidates((current) => {
      const merged = new Map(current.map((candidate) => [candidate.conceptId, candidate]));
      staged.forEach((candidate, conceptId) => merged.set(conceptId, candidate));
      return [...merged.values()];
    });
    setProducts(failedProducts.length ? failedProducts : [makeProduct()]);
    if (failedProducts.length) {
      setFailed(true);
      setNotice(`${completedProducts}상품·${completedOptions}옵션 추가 완료 · ${failedProducts.length}상품 실패. 실패 입력만 남겼습니다.`);
    } else if (calculationFormId) {
      setNotice(`${completedProducts}상품·${completedOptions}옵션 후보 추가 완료. 아직 발주안은 계산하지 않았습니다. 발주차시 초안 저장 전까지 새로고침·재계산 후에도 유지됩니다.`);
    } else {
      setNotice(`${completedProducts}상품·${completedOptions}옵션 후보를 저장했습니다.`);
    }
    setBusy(false);
  }

  return (
    <form
      id={formId}
      onSubmit={submit}
      aria-busy={busy}
      data-unsaved-product-count={inputProducts.length}
      data-unsaved-option-count={inputOptionCount}
      className={
        embedded
          ? "min-w-0 bg-white py-5 xl:border-l xl:border-slate-200 xl:pl-6"
          : "border-y border-slate-200 bg-white py-5"
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-black text-emerald-700">직접 신규상품 추가</p>
          {embedded ? <h3 className="mt-1 text-lg font-black text-slate-950">1688 상품·옵션 일괄 등록</h3> : <h2 className="mt-1 text-xl font-black text-slate-950">1688 상품·옵션 일괄 등록</h2>}
          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">링크와 모델명은 상품별로 한 번만 입력하고, 같은 상품의 옵션은 아래에서 추가하세요. 각 옵션에 별도 B코드와 수납공간이 배정됩니다. 1688에서 한 주문옵션이 색상·포장처럼 여러 선택값으로 구성되면 중국 옵션 칸에 선택 순서대로 콤마로 구분해 입력하세요.</p>
          <p className="mt-1 text-xs font-bold text-sky-700">입력 중인 상품과 계산 대기 후보는 이 브라우저에 자동 임시저장됩니다.</p>
        </div>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">새 입력 상품 {inputProducts.length}종 · 옵션 {inputOptionCount}개</span>
      </div>

      <div className="mt-5 grid gap-5">
        {products.map((product, productIndex) => (
          <fieldset key={product.id} disabled={busy} className="min-w-0 border-y border-slate-200 py-5">
            <legend className="sr-only">신규상품 {productIndex + 1}</legend>
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-black text-slate-950">상품 {productIndex + 1} 공통정보</p>
              {products.length > 1 ? <button type="button" onClick={() => removeProduct(product.id)} className="text-xs font-bold text-slate-600 underline hover:text-rose-700">상품 삭제</button> : null}
            </div>
            <div className={`mt-3 grid gap-4 ${embedded ? "md:grid-cols-2" : "lg:grid-cols-2"}`}>
              <div data-supplier-field><label className="block text-sm font-bold text-slate-900">1688 상품 링크 또는 번호<input data-manual-source-url value={product.sourceUrl} onChange={(event) => updateProduct(product.id, "sourceUrl", event.target.value)} type="text" inputMode="url" required placeholder="https://detail.1688.com/offer/...html" className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
              <SupplierPurchaseNotice value={product.sourceUrl} name={product.supplierName} /></div>
              <label className="text-sm font-bold text-slate-900">상품명·모델명<input value={product.productName} onChange={(event) => updateProduct(product.id, "productName", event.target.value)} required maxLength={240} placeholder="예: 접이식 주방 수납선반" className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
              <label className="text-sm font-bold text-slate-900">공급업체명 <span className="font-normal text-slate-500">(선택)</span><input value={product.supplierName} onChange={(event) => updateProduct(product.id, "supplierName", event.target.value)} maxLength={200} className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 px-3 py-2" /></label>
            </div>

            <div className="mt-5 border-t border-slate-200 pt-4">
              <div className="flex items-center justify-between gap-3"><p className="text-sm font-black text-slate-950">옵션별 B코드·수납 설정</p><span className="text-xs font-bold text-slate-500">{product.variants.length}개</span></div>
              <div className="mt-3 grid gap-3">
                {product.variants.map((variant, variantIndex) => (
                  <fieldset key={variant.id} className="min-w-0 border border-slate-200 bg-slate-50 p-4">
                    <legend className="sr-only">옵션 {variantIndex + 1}</legend>
                    <div className="flex items-center justify-between gap-3"><p className="text-sm font-black">옵션 {variantIndex + 1}</p>{product.variants.length > 1 ? <button type="button" onClick={() => removeVariant(product.id, variant.id)} className="text-xs font-bold text-slate-600 underline hover:text-rose-700">옵션 삭제</button> : null}</div>
                    <div className="mt-3 grid gap-4 md:grid-cols-2">
                      <label className="text-sm font-bold">판매 옵션명<input value={variant.saleOption} onChange={(event) => updateVariant(product.id, variant.id, "saleOption", event.target.value)} required maxLength={200} placeholder="예: 화이트 대형" className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" /></label>
                      <label className="text-sm font-bold">1688 중국 옵션<input value={variant.chinaOption} onChange={(event) => updateVariant(product.id, variant.id, "chinaOption", event.target.value)} required maxLength={300} placeholder="예: 透明 精灵耳贴【硅胶】, 60贴袋装" className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" /><span className="mt-1 block text-xs font-normal text-slate-500">여러 선택값은 콤마(,)로 구분합니다.</span></label>
                    </div>
                    <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
                      <fieldset><legend className="text-sm font-black">수납 공간</legend><div className="mt-2 flex flex-wrap gap-2"><label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"><input type="radio" name={`storage.${variant.id}`} checked={variant.storageSize === "S"} onChange={() => updateVariant(product.id, variant.id, "storageSize", "S")} required />소형</label><label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold"><input type="radio" name={`storage.${variant.id}`} checked={variant.storageSize === "L"} onChange={() => updateVariant(product.id, variant.id, "storageSize", "L")} required />대형</label></div></fieldset>
                      <label className="text-sm font-bold">1688 단가(위안) <span className="font-normal text-slate-500">(선택)</span><input value={variant.unitPriceCny} onChange={(event) => updateVariant(product.id, variant.id, "unitPriceCny", event.target.value)} type="number" min="0.01" step="0.01" className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" /></label>
                      <label className="text-sm font-bold">최소주문수량 <span className="font-normal text-slate-500">(선택)</span><input value={variant.moq} onChange={(event) => updateVariant(product.id, variant.id, "moq", event.target.value)} type="number" min="1" step="1" className="mt-2 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2" /></label>
                    </div>
                  </fieldset>
                ))}
              </div>
              <button type="button" onClick={() => addVariant(product.id)} className="mt-3 min-h-11 rounded-lg border border-emerald-300 bg-white px-4 py-2 text-sm font-black text-emerald-800 hover:border-emerald-600">+ 같은 상품 옵션 추가</button>
            </div>
            {product.error ? <p role="alert" className="mt-3 border-l-4 border-rose-500 bg-rose-50 px-3 py-2 text-sm font-bold text-rose-800">{product.error}</p> : null}
          </fieldset>
        ))}
      </div>

      <button type="button" onClick={addProduct} disabled={busy} className="mt-4 min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-black text-slate-800 hover:border-slate-500 disabled:cursor-wait disabled:opacity-50">+ 다른 상품 추가</button>

      {calculationFormId && stagedCandidates.length ? (
        <section className="mt-5 border-y border-emerald-200 bg-emerald-50 px-3 py-3" aria-label="계산 대기 수동 후보">
          <p className="text-sm font-black text-emerald-950">발주안 계산 준비 완료 · {stagedCandidates.length}개 옵션</p>
          <p className="mt-1 text-xs font-bold leading-5 text-emerald-900">{stagedHint ?? "아래 마지막 ‘준비된 후보로 발주안 계산’을 누르면 모두 계산 대상에 들어갑니다. 예산·MOQ·안전조건에 따라 최종 발주 수량과 포함 옵션 수는 달라질 수 있습니다."}</p>
          <div className="mt-2 grid gap-2">{stagedCandidates.map((candidate) => (
            <div key={candidate.conceptId} className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0"><strong className="block truncate">{candidate.productName} · {candidate.saleOption}</strong><span className="text-xs text-emerald-800">1688 {candidate.chinaOption} · {candidate.storageSize === "S" ? "소형" : "대형"}</span></span>
              <button type="button" onClick={() => setStagedCandidates((current) => current.filter((item) => item.conceptId !== candidate.conceptId))} className="shrink-0 text-xs font-bold text-slate-600 underline">제외</button>
              <input
                type="hidden"
                name="source"
                value={candidate.conceptId}
                form={calculationFormId}
                data-candidate-origin="manual"
                data-manual-product-name={candidate.productName}
              />
              <input type="hidden" name={`storage.${candidate.conceptId}`} value={candidate.storageSize} form={calculationFormId} />
            </div>
          ))}</div>
        </section>
      ) : null}

      <div className="mt-5 flex flex-wrap items-center gap-4">
        <button type="submit" disabled={busy || inputProducts.length === 0} className="min-h-11 rounded-lg bg-emerald-700 px-5 py-2 text-sm font-black text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300">
          {busy ? "새 입력 저장 중..." : failed ? `실패한 상품 ${inputProducts.length}종 다시 저장` : inputProducts.length === 0 ? "새로 저장할 입력 없음" : calculationFormId ? `새 입력 ${inputProducts.length}상품 · ${inputOptionCount}옵션 저장` : `새 입력 ${inputProducts.length}상품 · ${inputOptionCount}옵션 저장`}
        </button>
        {notice ? <p role={failed ? "alert" : "status"} className={`text-sm font-bold ${failed ? "text-rose-700" : "text-emerald-800"}`}>{notice}</p> : null}
      </div>
    </form>
  );
}
