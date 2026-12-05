import { monthlyDb } from "./monthlyPriceStore";
import { monthlyMonth, purchaseRunDraftId } from "./monthlyPriceCore";
import { correctionBasis } from "./receiptCorrectionPreviewStore";
import {
  correctionPolicyKey,
  type Outcome,
} from "./receiptCorrectionExecution";
import {
  readReceiptMarkets,
  type ReceiptMarket,
} from "./receiptUniverseMarkets";
import {
  ShoplingReadClient,
  shoplingReadConfigFromEnv,
} from "./shopling/shoplingReadClient";
import { manualHash } from "./receiptManualFlow";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import {
  exactDomeRow,
  domeRecoveryKind,
  dedicatedSourceKey,
  retainedProductCode,
  sameListing,
  splitOptionPrices,
} from "./receiptDomeRepair";

type Product = Record<string, unknown>;
export type SplitAnchor = {
  row: CorrectionRow;
  existingSourceKey?: string;
  sourceCode: string;
  cloneCode: string;
  originalDigest: string;
  peerDigest: string;
};
const operation = "RECEIPT_DOME_SPLIT";
const identity = (l: ReceiptMarket) =>
  JSON.stringify([l.id, l.key, l.mall, l.account, l.code]);
function peers(links: ReceiptMarket[]) {
  return manualHash(links.map(identity).sort());
}
function originalDigest(products: Product[]) {
  return manualHash(
    products
      .map((p) =>
        [
          "goods_key",
          "ptn_goods_cd",
          "prod_group",
          "sale_status",
          "sale_price",
          "list_price",
          "org_price",
          "model_no",
          "optId",
          "optPtnOptCd",
          "optBarcode",
          "optionName",
          "optStatus",
          "optAmt",
        ].map((k) => p[k]),
      )
      .sort((a, b) => String(a[8]).localeCompare(String(b[8]))),
  );
}
function cloneIdentity(p: Product) {
  return JSON.stringify(
    ["prod_group", "model_no", "optPtnOptCd", "optBarcode", "optionName"].map(
      (k) => p[k],
    ),
  );
}
function sameOptionSet(source: Product[], copy: Product[]) {
  const uniqueOptions = (rows: Product[]) =>
    rows.every((p) => p.optId != null && String(p.optId) !== "") &&
    new Set(rows.map((p) => String(p.optId))).size === rows.length &&
    new Set(rows.map(cloneIdentity)).size === rows.length;
  return (
    source.length > 0 &&
    source.length === copy.length &&
    uniqueOptions(source) &&
    uniqueOptions(copy) &&
    source.every((p) =>
      copy.some((other) => cloneIdentity(other) === cloneIdentity(p)),
    )
  );
}
async function readAnchorSet(draftId: string, month: string) {
  const db = await monthlyDb();
  const id = "dome-split:" + draftId + ":" + month;
  const q = await db
    .from("commerce_operation_runs")
    .select("input_snapshot")
    .eq("operation_type", operation)
    .eq("source_event_id", id)
    .maybeSingle();
  if (q.error) throw Error("분리 기준 원장 조회 실패");
  return {
    id,
    db,
    anchors: (q.data as { input_snapshot: { anchors: SplitAnchor[] } } | null)
      ?.input_snapshot.anchors,
  };
}
export async function prepareDomeSplits(
  rawId: unknown,
  rawMonth: unknown,
  create = false,
) {
  const draftId = purchaseRunDraftId(rawId),
    month = monthlyMonth(rawMonth);
  const { id, db, anchors } = await readAnchorSet(draftId, month);
  if (anchors) return anchors;
  if (!create) return [];
  const original = await db
    .from("commerce_operation_runs")
    .select("input_snapshot,result_snapshot")
    .eq("operation_type", "RECEIPT_POLICY_CORRECTION")
    .eq("source_event_id", "receipt-correction:" + draftId + ":" + month)
    .maybeSingle();
  const record = original.data as {
    input_snapshot: { rows: CorrectionRow[] };
    result_snapshot: { index: number; outcomes: Outcome[] };
  } | null;
  const input = record?.input_snapshot.rows;
  const progress = record?.result_snapshot;
  if (original.error || !input || progress?.index !== input.length)
    throw Error("기존 송신 완료 기록이 필요합니다.");
  const failed = (progress.outcomes as Outcome[]).filter(
    (o) => domeRecoveryKind(o) === "split",
  );
  if (!failed.length)
    throw Error("추가금 범위로 보류되거나 거절된 연동이 없습니다.");
  const basis = await correctionBasis(draftId, month);
  const config = shoplingReadConfigFromEnv(process.env),
    api = new ShoplingReadClient(config);
  const keys = failed.map((o) => o.key);
  if (new Set(keys).size !== keys.length)
    throw Error("상품별 분리 계정을 다시 확인하세요.");
  const [products, links] = await Promise.all([
    api.readProductsByIds(keys, { verifyProductList: true }),
    readReceiptMarkets(config, keys),
  ]);
  const snapshot: SplitAnchor[] = [];
  for (const o of failed) {
    const old = input.find((r) => exactDomeRow(r, o)),
      row = basis.eligible.find((r) => exactDomeRow(r, o));
    if (
      !row ||
      !old ||
      correctionPolicyKey(old) !== correctionPolicyKey(row) ||
      !row.details.every(
        (d) => d.cost && d.units === row.pack && d.offer && d.offer > 0,
      )
    )
      throw Error("입고·그룹 정책 재대조 필요");
    const leaves = products.filter((p) => String(p.goods_key) === o.key);
    const currentCode = retainedProductCode(leaves, o.key);
    const existingSourceKey = dedicatedSourceKey(currentCode);
    const sourceCode = existingSourceKey
      ? currentCode.slice(0, currentCode.lastIndexOf("_DOME_"))
      : currentCode;
    if (
      !/^[A-Za-z0-9_-]{1,35}$/.test(sourceCode) ||
      leaves.length !== row.details.length ||
      !row.details.every((d) =>
        leaves.some(
          (p) => String(p.optId) === d.optionId && p.optPtnOptCd === d.barcode,
        ),
      ) ||
      new Set(leaves.map(cloneIdentity)).size !== leaves.length
    )
      throw Error("원본 옵션 식별 확인 필요");
    const scope = links.filter((l) => l.key === o.key);
    if (scope.filter((l) => sameListing(row.link, l)).length !== 1)
      throw Error("기존 도매꾹 연동 확인 필요");
    if (existingSourceKey) {
      const sourceLink = { ...row.link, key: existingSourceKey };
      const prior = await db
        .from("commerce_operation_runs")
        .select("id")
        .eq("operation_type", operation)
        .contains("input_snapshot", {
          anchors: [
            {
              sourceCode,
              cloneCode: currentCode,
              row: { group: row.group, link: sourceLink },
            },
          ],
        })
        .limit(1);
      if (
        prior.error ||
        !Array.isArray(prior.data) ||
        !prior.data.length ||
        scope.length !== 1 ||
        existingSourceKey === o.key
      )
        throw Error("기존 전용 코드의 분리 이력·단독 연결 확인 필요");
      const [originalProducts, originalLinks] = await Promise.all([
        api.readProductsByIds([existingSourceKey], { verifyProductList: true }),
        readReceiptMarkets(config, [existingSourceKey]),
      ]);
      if (
        retainedProductCode(originalProducts, existingSourceKey) !==
          sourceCode ||
        originalLinks.some((l) => l.id === row.link.id) ||
        !sameOptionSet(originalProducts, leaves)
      )
        throw Error("전용 코드와 원본 옵션·계정 연결 확인 필요");
      snapshot.push({
        row,
        existingSourceKey,
        sourceCode,
        cloneCode: currentCode,
        originalDigest: originalDigest(originalProducts),
        peerDigest: peers(originalLinks),
      });
      continue;
    }
    snapshot.push({
      row,
      sourceCode,
      cloneCode: sourceCode + "_DOME_" + o.key,
      originalDigest: originalDigest(leaves),
      peerDigest: peers(scope.filter((l) => l.id !== o.id)),
    });
  }
  const owners = await api.readProductsByPartnerCodes(
    snapshot.map((a) => a.cloneCode),
    { verifyProductList: true },
  );
  if (
    owners.some(
      (p) =>
        !snapshot.some(
          (a) =>
            a.existingSourceKey &&
            a.cloneCode === p.ptn_goods_cd &&
            a.row.link.key === String(p.goods_key),
        ),
    ) ||
    snapshot.some(
      (a) =>
        a.existingSourceKey &&
        !owners.some(
          (p) =>
            p.ptn_goods_cd === a.cloneCode &&
            String(p.goods_key) === a.row.link.key,
        ),
    )
  )
    throw Error(
      "분리 시작 전에 같은 전용 코드가 이미 있습니다. 중복 생성 보류",
    );
  const res = await db.from("commerce_operation_runs").upsert(
    {
      operation_type: operation,
      source_event_id: id,
      source: "ops-center",
      correlation_id: id,
      status: "SUCCEEDED",
      finished_at: new Date().toISOString(),
      input_snapshot: { anchors: snapshot },
      result_snapshot: {},
    },
    { onConflict: "source_event_id", ignoreDuplicates: true },
  );
  if (res.error) throw Error("분리 전 원장 기준 저장 실패");
  return (await readAnchorSet(draftId, month)).anchors ?? [];
}
export async function inspectDomeSplit(a: SplitAnchor) {
  const sourceKey = a.existingSourceKey ?? a.row.link.key;
  const config = shoplingReadConfigFromEnv(process.env),
    api = new ShoplingReadClient(config);
  const found = await api.readProductsByPartnerCodes([a.cloneCode], {
    verifyProductList: true,
  });
  const candidate = [...new Set(found.map((p) => String(p.goods_key)))];
  if (
    candidate.length > 1 ||
    found.some((p) => p.ptn_goods_cd !== a.cloneCode) ||
    candidate.includes(sourceKey) ||
    (a.existingSourceKey && candidate[0] !== a.row.link.key)
  )
    throw Error("전용 상품의 중복 또는 원본 일치");
  const clone = candidate[0];
  if (clone && !/^\d{5,9}$/.test(clone))
    throw Error("전용 샵플링 상품코드 확인 필요");
  const keys = clone ? [sourceKey, clone] : [sourceKey];
  const [products, links] = await Promise.all([
    api.readProductsByIds(keys, { verifyProductList: true }),
    readReceiptMarkets(config, keys),
  ]);
  const source = products.filter((p) => String(p.goods_key) === sourceKey);
  if (
    originalDigest(source) !== a.originalDigest ||
    peers(
      links.filter((l) => l.key === sourceKey && l.id !== a.row.link.id),
    ) !== a.peerDigest
  )
    throw Error("원본 가격·옵션 또는 다른 마켓 연동이 변경되어 보류");
  const current = links.filter((l) => l.id === a.row.link.id);
  if (
    current.length !== 1 ||
    !sameListing(a.row.link, current[0]) ||
    (a.existingSourceKey && current[0].key !== clone)
  )
    throw Error("기존 도매꾹 상품번호·계정 재확인 필요");
  const cloneLinks = links.filter((l) => l.key === clone);
  if (cloneLinks.some((l) => !sameListing(a.row.link, l)))
    throw Error("전용 코드에 다른 마켓 연동이 있어 보류");
  const info = {
    link: a.row.link,
    cloneCode: a.cloneCode,
    sourceCode: a.sourceCode,
    clone: clone || "",
    peerCount: links.filter(
      (l) => l.key === sourceKey && l.id !== a.row.link.id,
    ).length,
  };
  if (!clone) return { ...info, state: "copy" as const };
  const copied = products.filter((p) => String(p.goods_key) === clone);
  if (
    retainedProductCode(copied, clone) !== a.cloneCode ||
    !sameOptionSet(source, copied)
  )
    throw Error("복사본의 그룹·모델·옵션·바코드 불일치");
  const { base, amounts } = splitOptionPrices(
    a.row.details.map((d) => d.offer!),
  );
  const row: CorrectionRow = {
    ...a.row,
    target: base,
    link: { ...a.row.link, key: clone },
    details: a.row.details.map((d, i) => {
      const src = (a.existingSourceKey ? copied : source).find(
        (p) => String(p.optId) === d.optionId && p.optPtnOptCd === d.barcode,
      );
      if (!src) throw Error("입고 옵션번호·바코드 재조회 필요");
      return {
        ...d,
        optionId: String(
          copied.find((p) => cloneIdentity(p) === cloneIdentity(src))!.optId,
        ),
        targetSurcharge: amounts[i],
      };
    }),
  };
  return {
    ...info,
    row,
    state: current[0].key === clone ? ("ready" as const) : ("map" as const),
  };
}
export async function splitDashboard(
  id: unknown,
  month: unknown,
  create: boolean,
) {
  const anchors = await prepareDomeSplits(id, month, create);
  const items = [];
  for (const a of anchors) {
    try {
      const { state, clone, peerCount } = await inspectDomeSplit(a);
      items.push({
        link: a.row.link,
        sourceCode: a.sourceCode,
        cloneCode: a.cloneCode,
        clone,
        state,
        peerCount,
        reason: "",
      });
    } catch (e) {
      items.push({
        link: a.row.link,
        sourceCode: a.sourceCode,
        cloneCode: a.cloneCode,
        clone: "",
        state: "hold",
        peerCount: 0,
        reason: e instanceof Error ? e.message : "확인 필요",
      });
    }
  }
  return items;
}
