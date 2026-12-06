import { domePriceConstraint } from "./receiptSharedPolicy.ts";
import { equalMotifPolicy } from "./receiptMotifPolicy.ts";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import {
  compareSavedPrices,
  type PreviewItem,
} from "./receiptCorrectionPreview.ts";
import {
  matchStorefront,
  type StorefrontObservation,
} from "./receiptMarketObservation.ts";
import {
  monthlyMallPrices,
  monthlyValidateObservation,
} from "./monthlyPriceObservation.ts";
import { manualHash } from "./receiptManualFlow.ts";
import type { SerialReceipt } from "./receiptSerialFlow";

export const stages = ["parent", "options", "price"] as const;
// JSONB may reorder keys. Hash only the identities and policy inputs that authorize writes.
export function correctionPolicyKey(r: CorrectionRow) {
  return manualHash([
    "receipt-correction-policy-v1",
    r.link.id,
    r.link.key,
    r.link.mall,
    r.link.account,
    r.link.code,
    r.group,
    ...(r.catalogGroup ? ["source-group",r.catalogGroup] : []),
    r.price,
    r.target,
    r.pack,
    r.options === "해당 없음",
    ...(equalMotifPolicy(r) ? ["equal-leaf",r.details.filter(d=>d.name!=="나뭇잎").map(d=>[d.name,d.available]).sort()] : []),
    r.details
      .map((d) => [
        d.optionId,
        d.barcode,
        d.name,
        d.cost,
        d.units,
        d.offer,
        d.targetSurcharge,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]);
}
export type Stage = (typeof stages)[number];
export type Edit =
  | { kind: "parent" }
  | { kind: "supplier"; before: string; after: string }
  | {
      kind: "option";
      id: string;
      code: string;
      state: string;
      saved: number;
      amount?: number;
      status?: "B";
    }
  | {
      kind: "price";
      before: ReturnType<typeof monthlyMallPrices>;
      target: number;
    };
export type Outcome = {
  id: string;
  key: string;
  market: string;
  account: string;
  marketChecked?: boolean;
  beforeWrites?: true;
  writeNote?: string;
  target?: number | null;
  observed?: StorefrontObservation;
  result: "반영 확인" | "확인 필요" | "마켓 거절" | "샵플링 송신 확인";
  reason: string;
  receipts: SerialReceipt[];
  stages: Stage[];
};
export type Progress = {
  localSupplierSaves?: string[];
  writeNote?: string;
  version: number;
  index: number;
  phase: "inspect" | "writing" | "send" | "market";
  attempts: string[];
  stages: Stage[];
  receipts: SerialReceipt[];
  permit?: string;
  until?: number;
  settleDeadline?: number;
  outcomes: Outcome[];
};
export function initialProgress(): Progress {
  return {
    version: 0,
    index: 0,
    phase: "inspect",
    attempts: [],
    stages: [],
    receipts: [],
    outcomes: [],
  };
}
export function policyMarketResult(
  row: CorrectionRow,
  market: StorefrontObservation,
) {
  if (
    !row.pack ||
    !row.target ||
    !sameMarket(row, market) ||
    market.pack !== row.pack
  )
    return "마켓 계정·판매단위 확인 필요";
  const motif=equalMotifPolicy(row);
  if (motif && market.options?.length!==row.details.length) return "물통커버 무늬 구성 확인 필요";
  return matchStorefront(market, {
    base: row.target,
    pack: row.pack,
    multi: row.options !== "해당 없음",
    options: row.details.map((d) => ({
      names: [d.name],
      amount: d.targetSurcharge ?? 0,
      ...(motif && d.name!=="나뭇잎" ? {available:d.available!} : {}),
    })),
  });
}
function sameMarket(row: CorrectionRow, market: StorefrontObservation) {
  const { link } = row;
  return (
    market.state === "observed" &&
    market.link.id === link.id &&
    market.link.account === link.account &&
    market.link.key === link.key &&
    market.link.mall === link.mall &&
    market.link.code === link.code
  );
}
export function correctionDecision(
  row: CorrectionRow,
  stored: PreviewItem["stored"],
  evidence: unknown,
  market: StorefrontObservation,
  isolatedDome = false,
) {
  const edits: Edit[] = [];
  if (
    !row.target ||
    !row.pack ||
    !sameMarket(row, market) ||
    market.pack !== row.pack ||
    market.onSale === undefined ||
    !market.base
  )
    throw Error("현재 마켓 상품·계정·구성 수량·가격 확인 필요");
  if (
    !row.details.length ||
    row.details.some(
      (d) =>
        !d.cost ||
        d.units !== row.pack ||
        !d.offer ||
        (row.options !== "해당 없음" &&
          (d.targetSurcharge === null || (d.targetSurcharge < 0 && !(isolatedDome && row.link.mall === "SMALL_00069" && d.targetSurcharge > -row.target!)))) ||
        row.target! + (row.options === "해당 없음" ? 0 : d.targetSurcharge!) !==
          d.offer,
    )
  )
    throw Error("최신 입고원가로 계산한 마켓·그룹별 옵션 구매가 확인 필요");
  const constraint = domePriceConstraint(row, market);
  if (constraint) throw Error(constraint);
  const preview = compareSavedPrices(
    {
      link: row.link,
      name: row.name,
      market: row.market,
      group: row.group,
      direction: row.price,
      base: market.base,
      target: row.target,
      stored,
    },
    evidence,
  );
  if (preview.issues.length) throw Error(preview.issues.join(" · "));
  const norm = (s: string) =>
    s.normalize("NFKC").replace(/[\s/]/g, "").toLowerCase();
  if (
    stored.options.length &&
    (!market.options ||
      market.options.length !== stored.options.length ||
      row.details.some(
        (d) =>
          !d.name ||
          market.options!.filter((o) => norm(o.name) === norm(d.name))
            .length !== 1,
      ) ||
      new Set(row.details.map((d) => norm(d.name))).size !==
        stored.options.length)
  )
    throw Error("실제 판매 옵션의 이름·구성 수량 확인 필요");
  if (
    !stored.options.length &&
    market.options?.length &&
    !(
      market.options.length === 1 &&
      row.details.length === 1 &&
      norm(market.options[0].name) === norm(row.details[0].name) &&
      !!row.details[0].name &&
      market.options[0].available &&
      market.options[0].surcharge === 0
    )
  )
    throw Error("실제 마켓에 추가 옵션이 있어 상품 구성 확인 필요");
  if (stored.parent === "품절") edits.push({ kind: "parent" });
  for (const o of stored.options) {
    if (o.target === null || o.saved === null)
      throw Error("옵션 추가금 확인 필요");
    if ((!o.preserveState && o.state === "품절") || o.saved !== o.target)
      edits.push({
        kind: "option",
        id: o.id,
        code: o.code,
        state: o.state === "판매중" ? "B" : "C",
        saved: o.saved,
        ...(!o.preserveState && o.state === "품절" ? { status: "B" as const } : {}),
        ...(o.saved !== o.target ? { amount: o.target } : {}),
      });
  }
  const before = monthlyMallPrices(
    monthlyValidateObservation(evidence, row.link.key),
    row.link.mall,
  );
  if (
    before.sellPrice !== row.target ||
    before.consumerPrice !== row.target * 2
  )
    edits.push({ kind: "price", before, target: row.target });
  const needs = new Set<Stage>();
  if (stored.parent === "품절" || !market.onSale) needs.add("parent");
  if (
    stored.options.length &&
    (edits.some((e) => e.kind === "option") ||
      !market.onSale ||
      row.details.some((d) => {
        const options = market.options?.filter(
          (o) => norm(o.name) === norm(d.name),
        );
        return (
          options?.length === 1 &&
          ((!stored.options.find(o=>o.id===d.optionId)?.preserveState && !options[0].available) || options[0].surcharge !== d.targetSurcharge)
        );
      }))
  )
    needs.add("options");
  if (equalMotifPolicy(row)) {
    for (const o of stored.options.filter(o=>o.preserveState)) {
      const current=market.options?.find(m=>norm(m.name)===norm(o.name));
      const audited=row.details.find(d=>d.optionId===o.id);
      if (!current || current.available!==audited?.available ||
          ((needs.has("options") || needs.has("parent")) && current.available!==(o.state==="판매중")))
        throw Error("다른 무늬의 판매상태를 보존할 수 없어 재대조 필요");
    }
  }
  if (market.base !== row.target || edits.some((e) => e.kind === "price"))
    needs.add("price");
  return { edits, stages: stages.filter((s) => needs.has(s)) };
}
export function editId(edit: Edit) {
  return edit.kind === "option" ? "option:" + edit.id : edit.kind;
}
export function batchFor(jobId: string, row: CorrectionRow, p: Progress) {
  const stage = p.stages[p.receipts.length];
  if (!stage || !row.target) throw Error("진행할 송신 단계가 없습니다.");
  const rows = [
    {
      id: row.link.id,
      key: row.link.key,
      mall: row.link.mall,
      label: row.market,
      account: row.link.account,
      code: row.link.code,
      expectedPrice: row.target,
    },
  ];
  return {
    stage,
    token: manualHash(["receipt-correction-v1", jobId, stage, rows]),
    rows,
    offset: 0,
  };
}
export function finishLink(
  row: CorrectionRow,
  p: Progress,
  result: Outcome["result"],
  reason: string,
  observed?: StorefrontObservation,
): Progress {
  return {
    ...initialProgress(),
    index: p.index + 1,
    version: p.version,
    outcomes: [
      ...p.outcomes,
      {
        id: row.link.id,
        key: row.link.key,
        market: row.market,
        account: row.link.account,
        result,
        reason,
        ...(p.writeNote ? {writeNote:p.writeNote} : {}),
        target: row.target,
        observed,
        marketChecked: p.phase === "market",
        ...(result === "확인 필요" && p.phase === "inspect" && !p.permit &&
          !p.attempts.length && !p.stages.length && !p.receipts.length ? {beforeWrites: true as const} : {}),
        stages: p.stages.slice(0, p.receipts.length),
        receipts: p.receipts,
      },
    ],
  };
}
