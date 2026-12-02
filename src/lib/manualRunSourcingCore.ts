import type { SourcingBudgetPlan } from "./sourcingBudgetPlan.ts";

export type ManualSourceChoice = { conceptId: string; storageSize: "S" | "L" };
export type ManualSourceLine = ManualSourceChoice & {
  productName: string;
  saleOption: string;
  chinaOption: string;
  quantity: number;
  estimatedCostKrw: number;
  barcode: string | null;
};

export function manualSourceChoices(value: unknown): ManualSourceChoice[] {
  if (!Array.isArray(value) || !value.length || value.length > 20)
    throw new Error("MANUAL_SOURCE_SELECTION_INVALID");
  const seen = new Set<string>();
  return value
    .map((row) => {
      if (
        !row ||
        typeof row.conceptId !== "string" ||
        !row.conceptId.trim() ||
        row.conceptId.length > 120 ||
        seen.has(row.conceptId) ||
        !["S", "L"].includes(row.storageSize)
      )
        throw new Error("MANUAL_SOURCE_SELECTION_INVALID");
      seen.add(row.conceptId);
      return { conceptId: row.conceptId, storageSize: row.storageSize };
    })
    .sort((a, b) => a.conceptId.localeCompare(b.conceptId));
}

// Manual intake assigns one concept per entered option. Every choice must have exactly one result.
export function manualSourceLines(
  plan: SourcingBudgetPlan,
  choices: ManualSourceChoice[],
): ManualSourceLine[] {
  const sizes = new Map(choices.map((row) => [row.conceptId, row.storageSize]));
  const rows = [
    ...plan.allocation.selected.flatMap((p) =>
      p.selectedVariants.map((v) => ({
        conceptId: p.conceptId,
        productName: p.canonicalNameKo,
        saleOption: v.saleOption,
        chinaOption: v.chinaOption,
        quantity: v.quantity,
        estimatedCostKrw: v.estimatedCostKrw,
        storageSize: v.storageSize,
        barcode: null,
      })),
    ),
    ...plan.reusedConfirmedVariants,
  ];
  if (
    rows.length !== choices.length ||
    new Set(rows.map((r) => r.conceptId)).size !== choices.length ||
    rows.some(
      (r) =>
        !sizes.has(r.conceptId) ||
        sizes.get(r.conceptId) !== r.storageSize ||
        !r.productName ||
        !r.saleOption ||
        !r.chinaOption ||
        !Number.isSafeInteger(r.estimatedCostKrw) ||
        r.estimatedCostKrw < 0 ||
        !Number.isSafeInteger(r.quantity) ||
        r.quantity < 1,
    )
  ) {
    throw new Error("MANUAL_SOURCE_SELECTION_CHANGED");
  }
  if (
    new Set(plan.reusedConfirmedVariants.map((r) => r.barcode)).size !== plan.reusedConfirmedVariants.length
  ) {
    throw new Error("MANUAL_SOURCE_SELECTION_CHANGED");
  }
  return rows
    .map((row) => ({
      conceptId: row.conceptId,
      storageSize: sizes.get(row.conceptId)!,
      productName: row.productName,
      saleOption: row.saleOption,
      chinaOption: row.chinaOption,
      quantity: row.quantity,
      estimatedCostKrw: row.estimatedCostKrw,
      barcode: row.barcode,
    }))
    .sort((a, b) => a.conceptId.localeCompare(b.conceptId));
}

type Commitment = {
  barcode: string;
  sourceSystem: string;
  sourceRunId: string | null;
  status: string;
  requestedQuantity: number;
  latestPayload: unknown;
};

export function verifyManualSourcingReservation(
  row: ManualSourceLine,
  draftId: string,
  commitments: Commitment[],
  receipt?: { intakeId: string; outboxId: string },
) {
  const matches = commitments.filter(
    (c) => c.sourceSystem === "fast-purchase-mvp" && c.sourceRunId === draftId && c.barcode === row.barcode,
  );
  const saved = matches[0];
  const p = saved?.latestPayload as Record<string, unknown> | null;
  if (
    matches.length !== 1 ||
    saved.status !== "RESERVED" ||
    saved.requestedQuantity !== row.quantity ||
    p?.sourcingConfirmed !== true ||
    p.sourcingConceptId !== row.conceptId ||
    !p.sourcingIntakeId ||
    !p.sourcingOutboxId ||
    !p.supplierLink ||
    !p.modelNo ||
    (receipt && (receipt.intakeId !== p.sourcingIntakeId || receipt.outboxId !== p.sourcingOutboxId)) ||
    p.saleOption !== row.saleOption ||
    p.chinaOption !== row.chinaOption
  )
    throw new Error("MANUAL_SOURCE_RECEIPT_MISMATCH");
}
