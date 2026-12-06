import { monthlyHash } from "./monthlyPriceCore";
import { readReceiptCorrectionScope } from "./receiptUniverseCorrectionStore";
import {
  inspectStoredProduct,
  previewTargets,
  type PreviewItem,
} from "./receiptCorrectionPreview";
import { readReceiptMarkets } from "./receiptUniverseMarkets";
import {
  ShoplingReadClient,
  shoplingReadConfigFromEnv,
} from "./shopling/shoplingReadClient";

// Page by goods so accounts sharing a popup always use the same price observation.
const goodsPerPage = 4;
export async function correctionBasis(id: unknown, month: unknown) {
  const scope = await readReceiptCorrectionScope(id, month);
  const { eligible, pending } = previewTargets(scope.rows);
  const revision = monthlyHash([
    "receipt-preview-v2",
    id,
    month,
    scope.checkedAt,
    eligible.map((r) => ({
      ...r,
      details: [...r.details].sort((a, b) =>
        a.optionId.localeCompare(b.optionId),
      ),
    })),
  ]);
  return { eligible, pending, revision, checkedAt: scope.checkedAt, scope };
}
export async function readCorrectionPreview(
  id: unknown,
  month: unknown,
  page: number,
  previousRevision: string | null,
) {
  const { eligible, pending, revision, checkedAt } = await correctionBasis(
    id,
    month,
  );
  if ((page > 0 || previousRevision !== null) && previousRevision !== revision)
    throw Error(
      "입고 대조 또는 가격 정책이 바뀌었습니다. 미리보기를 다시 시작하세요.",
    );
  const goods = [...new Set(eligible.map((r) => r.link.key))];
  const pages = Math.max(1, Math.ceil(goods.length / goodsPerPage));
  if (page >= pages) throw Error("미리보기 페이지 범위를 확인하세요.");
  const keys = goods.slice(page * goodsPerPage, (page + 1) * goodsPerPage);
  const rows: PreviewItem[] = [];
  if (keys.length) {
    const config = shoplingReadConfigFromEnv(process.env);
    const [products, links] = await Promise.allSettled([
      new ShoplingReadClient(config).readProductsByIds(keys, {
        verifyProductList: true,
      }),
      readReceiptMarkets(config, keys),
    ]);
    const variants = products.status === "fulfilled" ? products.value : [];
    const markets = links.status === "fulfilled" ? links.value : [];
    const error =
      products.status === "rejected" ||
      variants.some((p) => !keys.includes(String(p.goods_key)))
        ? "샵플링 상품·옵션 원장 조회 실패"
        : links.status === "rejected"
          ? "샵플링 마켓 계정 연동 조회 실패"
          : "";
    for (const r of eligible.filter((r) => keys.includes(r.link.key))) {
      rows.push({
        link: r.link,
        name: r.name,
        market: r.market,
        target: r.target!,
        base: r.base,
        direction: r.price,
        group: r.group,
        stored: inspectStoredProduct(
          r,
          variants.filter((p) => String(p.goods_key) === r.link.key),
          markets,
          error,
        ),
      });
    }
  }
  return {
    revision,
    checkedAt,
    total: eligible.length,
    pending,
    page,
    pages,
    rows,
  };
}
