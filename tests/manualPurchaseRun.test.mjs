import assert from "node:assert/strict";
import test from "node:test";
import { loadPurchaseCycleModule as load } from "./helpers/purchaseCycleHarness.mjs";
import * as replayModule from "../src/domain/sourcing-purchase-replay.ts";
import * as cycle from "../src/lib/purchaseRunCycle.ts";
import * as selection from "../src/lib/manualRunSourcingCore.ts";
import { sameDayPurchaseRun, replaceablePriorPurchaseRun } from "../src/lib/purchaseRunStartPolicy.ts";
import { buildPurchaseRunHistory } from "../src/lib/purchaseRunHistory.ts";

const date = "2026-12-02";
const draftId = "fast-purchase-draft:dec0de00000000000000";
const choices = [{ conceptId: "manual-grey", storageSize: "S" }];
const variant = {
  quantity: 10,
  estimatedCostKrw: 9000,
  storageSize: "S",
  saleOption: "회색",
  chinaOption: "灰色",
};
const selected = { conceptId: "manual-grey", canonicalNameKo: "파우치", selectedVariants: [variant] };
const barcode = "BBB1-1";
const openMonth = { assertInternalChinaMonthlyPurchaseOpen: async (month) => assert.equal(month, "2026-12") };
const plan = {
  supportsTargetDraft: true,
  readyForConfirmation: true,
  targetCycleMonth: "2026-12",
  totalCashKrw: 100000,
  sourcingBudgetKrw: 15000,
  sourcingBudgetPercent: 15,
  blockers: [],
  allocation: { selected: [selected] },
  reusedConfirmedVariants: [],
};
const commitment = {
  sourceSystem: "fast-purchase-mvp",
  sourceRunId: draftId,
  barcode,
  status: "RESERVED",
  requestedQuantity: 10,
  latestPayload: {
    sourcingConfirmed: true,
    sourcingConceptId: "manual-grey",
    sourcingIntakeId: "in",
    sourcingOutboxId: "out",
    supplierLink: "https://detail.1688.com/offer/12345678.html",
    modelNo: "AAA001",
    saleOption: variant.saleOption,
    chinaOption: variant.chinaOption,
  },
};

test("an empty manual draft is visible and resumable; a past manual draft cannot be recycled by the automatic builder", () => {
  const row = {
    draftId,
    cycleStartDate: date,
    createdAt: date,
    updatedAt: date,
    manualRun: true,
    lineCount: 0,
    openQuantity: 0,
    receivedQuantity: 0,
    orderedQuantity: 0,
    cancelledQuantity: 0,
  };
  assert.equal(sameDayPurchaseRun([row], date), row);
  assert.equal(buildPurchaseRunHistory([row])[0].state, "DRAFT");
  assert.equal(replaceablePriorPurchaseRun([{ ...row, openQuantity: 4 }], "2026-12-03"), null);
  assert.equal(sameDayPurchaseRun([{ ...row, manualRun: false }], date), null);
});

test("concurrent starts reserve one mode per date and a repeated manual start keeps the initial budget", async () => {
  const persisted = new Map();
  const admin = {
    from: () => {
      let id;
      return {
        select() {
          return this;
        },
        eq(_, value) {
          id = value;
          return this;
        },
        async maybeSingle() {
          return { data: persisted.get(id) || null };
        },
        async upsert(row, options) {
          assert.equal(options.onConflict, "source_event_id");
          assert.equal(options.ignoreDuplicates, true);
          if (!persisted.has(row.source_event_id)) persisted.set(row.source_event_id, structuredClone(row));
          return {};
        },
      };
    },
  };
  const service = load("src/lib/purchaseRunMode.ts", {
    "./purchaseRunCycle.ts": cycle,
    "@/lib/supabase/admin": { createSupabaseAdminClient: async () => admin },
  });
  const input = {
    mode: "manual",
    draftId: service.manualPurchaseDraftId(date),
    cycle: cycle.inferPurchaseRunCycleBasis({ targetDate: date, drafts: [] }),
    cashLimitKrw: 400000,
    sourcingBudgetPercent: 15,
    createdAt: date,
  };
  const result = await Promise.allSettled([
    service.claimPurchaseRunMode(date, input),
    service.claimPurchaseRunMode(date, null),
  ]);
  assert.equal(result[0].status, "fulfilled");
  assert.match(result[1].reason.message, /ALREADY_SELECTED/);
  assert.equal(
    (await service.claimPurchaseRunMode(date, { ...input, cashLimitKrw: 900000 })).cashLimitKrw,
    400000,
  );
  assert.equal(persisted.size, 1);
});

function sourcingFixture(currentPlan = plan, savedRows = []) {
  let writes = 0;
  const rows = [...savedRows];
  const service = load("src/lib/manualRunSourcing.ts", {
    "@/lib/internalChinaMonthlyPurchaseClose": openMonth,
    "@/lib/manualRunSourcingCore": selection,
    "@/lib/purchaseRunMode": {
      loadManualPurchaseRun: async () => ({
        cashLimitKrw: 100000,
        sourcingBudgetPercent: 15,
        cycle: { cycleStartDate: date },
      }),
    },
    "@/lib/purchaseCyclePreflightSpend": {},
    "@/lib/purchaseCyclePreflightDraftCore": { sourcingBudgetDecisionFingerprint: () => "tested-decision" },
    "@/lib/chinaOrderLedger": { loadChinaOrderLedger: async () => ({ commitments: rows, error: null }) },
    "@/lib/sourcingBudgetPlan": {
      loadSourcingBudgetPlan: async () => currentPlan,
      confirmSourcingBudgetPlan: async (input) => {
        writes++;
        assert.equal(input.targetDraftId, draftId);
        rows.push(commitment);
        return {
          ok: true,
          status: "COMPLETE",
          selectedCount: 1,
          confirmedCount: 1,
          results: [
            {
              conceptId: "manual-grey",
              purchaseDraftId: draftId,
              assignedCode: barcode,
              intakeId: "in",
              outboxId: "out",
              status: "SOURCING_CONFIRMED",
              purchaseOutboxStatus: "SENT",
              quantity: 10,
              externalLineId: draftId + ":" + barcode,
            },
          ],
        };
      },
    },
  });
  return { call: (decision) => service.manualRunSourcing(draftId, choices, decision), writes: () => writes };
}

test("a new 1688 option can be previewed alone, then requires the same draft, option, quantity and acknowledged handoff", async () => {
  const f = sourcingFixture();
  assert.equal((await f.call(null)).lines[0].quantity, 10);
  assert.equal(f.writes(), 0);
  await assert.rejects(f.call("stale"), /SELECTION_CHANGED/);
  assert.equal(f.writes(), 0);
  const saved = await f.call((await f.call(null)).decision);
  assert.equal(saved.committed, true);
  assert.equal(saved.lines[0].barcode, barcode);
  assert.equal(f.writes(), 1);
  const reused = {
    ...choices[0],
    ...variant,
    barcode,
    productName: "파우치",
    handoff: {
      draftId,
      status: "SENT",
      externalLineId: draftId + ":" + barcode,
      intakeId: "in",
      outboxId: "out",
    },
  };
  const replayPlan = { ...plan, allocation: { selected: [] }, reusedConfirmedVariants: [reused] };
  const replay = sourcingFixture(replayPlan, [commitment]);
  assert.equal((await replay.call((await replay.call(null)).decision)).committed, true);
  assert.equal(replay.writes(), 0);
  for (const row of [
    { ...commitment, sourceRunId: "prior" },
    { ...commitment, requestedQuantity: 20 },
    { ...commitment, latestPayload: { ...commitment.latestPayload, sourcingIntakeId: "wrong" } },
  ]) {
    const f = sourcingFixture(replayPlan, [row]);
    await assert.rejects(f.call(null), /RECEIPT_MISMATCH/);
    assert.equal(f.writes(), 0);
  }
});

test("empty, duplicate, missing and unexpected options, old sourcing engines and progressed drafts fail before confirmation", async () => {
  for (const value of [[], [...choices, ...choices], [null]])
    assert.throws(() => selection.manualSourceChoices(value));
  for (const p of [
    { ...plan, supportsTargetDraft: false },
    { ...plan, allocation: { selected: [] } },
    { ...plan, allocation: { selected: [selected, selected] } },
    { ...plan, readyForConfirmation: false, blockers: ["WAREHOUSE_GATE_NOT_READY"] },
  ]) {
    const f = sourcingFixture(p);
    await assert.rejects(f.call("tested-decision"));
    assert.equal(f.writes(), 0);
  }
  const progressed = sourcingFixture(plan, [{ ...commitment, orderedQuantity: 3 }]);
  await assert.rejects(progressed.call("tested-decision"), /DRAFT_CLOSED/);
  assert.equal(progressed.writes(), 0);
});

test("targeted ingress saves in the selected run after an earlier same-month receipt and reuses its original launch record", async () => {
  const priorId = "fast-purchase-draft:11111111111111111111";
  const db = [
    {
      sourceSystem: "fast-purchase-mvp",
      sourceRunId: priorId,
      orderedQuantity: 4,
      receivedQuantity: 4,
      status: "RECEIVED",
      latestPayload: {},
    },
  ];
  const starts = [],
    writes = [];
  const ingress = load(
    "src/lib/sourcingPurchaseIngress.ts",
    {
      "@/lib/internalChinaMonthlyPurchaseClose": openMonth,
      "@/domain/sourcing-purchase-replay": replayModule,
      "@/lib/purchaseRunCycle": cycle,
      "@/lib/monthlyPurchasePolicy": { seoulCalendarMonth: () => "2026-12" },
      "@/lib/supabase/admin": { createSupabaseAdminHeaders: () => ({}) },
      "@/lib/purchaseRunMode": {
        loadManualPurchaseRun: async (id) =>
          id === draftId
            ? { draftId, cycle: cycle.inferPurchaseRunCycleBasis({ targetDate: date, drafts: [] }) }
            : null,
        manualPurchaseDraftId: (day) => (day === date ? draftId : "next-date-mode"),
      },
      "@/lib/chinaOrderLedger": {
        loadChinaOrderLedger: async () => ({ commitments: db }),
        normalizeChinaOrderCommitmentEvent: (x) => x,
        chinaOrderCommitmentCycleMonth: () => "2026-12",
      },
      "@/lib/sourcingLaunchMaterialization": {
        materializeSourcingReservedLaunchItem: async (row) => {
          starts.push(row);
          return { itemId: row.intakeId, lifecycleStatus: "RESERVED" };
        },
      },
    },
    {
      process: { env: { NEXT_PUBLIC_SUPABASE_URL: "https://db.invalid", SUPABASE_SECRET_KEY: "fixture" } },
      fetch: async (url, init) => {
        assert.match(url, /^https:\/\/db\.invalid\/rest\/v1\/commerce_operation_runs\?/);
        const [{ input_snapshot: event }] = JSON.parse(init.body);
        writes.push(event);
        db.push({
          ...event,
          latestPayload: event.payload,
          reservedAt: event.occurredAt,
          updatedAt: event.occurredAt,
        });
        return Response.json([{ source_event_id: event.sourceEventId }]);
      },
    },
  );
  const input = {
    targetDraftId: draftId,
    conceptId: "manual-grey",
    intakeId: "12345678-1234-4567-89ab-123456789abc",
    outboxId: "12345678-1234-4567-89ab-123456789abd",
    barcode,
    modelNumber: "AAA001",
    productName: "파우치",
    quantity: 10,
    unitPriceCny: 4,
    saleOption: "회색",
    chinaOption: "灰色",
    supplierLink: "https://detail.1688.com/offer/12345678.html",
    sourceConfirmedAt: date,
  };
  await assert.rejects(
    ingress.ingestSourcingPurchase({ ...input, targetDraftId: priorId }),
    /TARGET_DRAFT_INVALID/,
  );
  await assert.rejects(
    ingress.ingestSourcingPurchase({ ...input, targetDraftId: undefined }),
    /TARGET_DRAFT_REQUIRED/,
  );
  assert.equal(writes.length, 0);
  const first = await ingress.ingestSourcingPurchase(input),
    replay = await ingress.ingestSourcingPurchase(input);
  assert.equal(first.draftId, draftId);
  assert.equal(first.externalLineId, draftId + ":" + barcode);
  assert.equal(first.launchItemId, input.intakeId);
  assert.equal(replay.duplicate, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].payload.cycleStartDate, date);
  assert.equal(writes[0].status, "RESERVED");
  assert.equal(writes[0].payload.externalOrderExecuted, false);
  assert.equal(starts.length, 2);
  assert.equal(starts[0].sourceLineId, starts[1].sourceLineId);
  await assert.rejects(
    ingress.ingestSourcingPurchase({ ...input, targetDraftId: priorId }),
    /TARGET_DRAFT_CONFLICT/,
  );
  await assert.rejects(
    ingress.ingestSourcingPurchase({ ...input, chinaOption: "红色" }),
    /TARGET_DRAFT_CONFLICT/,
  );
  assert.equal(writes.length, 1);
  assert.equal(starts.length, 2);

  // On a later date the ordinary flow can select its own open run despite a completed manual receipt this month.
  db[0] = { ...db[0], openQuantity: 5, orderedQuantity: 0, receivedQuantity: 0, status: "RESERVED" };
  db[1] = { ...db[1], openQuantity: 0, orderedQuantity: 10, receivedQuantity: 10, status: "RECEIVED" };
  const ordinary = await ingress.ingestSourcingPurchase({
    ...input,
    sourceConfirmedAt: "2026-12-03T03:00:00Z",
    targetDraftId: undefined,
    intakeId: "12345678-1234-4567-89ab-123456789ab1",
    outboxId: "12345678-1234-4567-89ab-123456789ab2",
    barcode: "BBB2-2",
  });
  assert.equal(ordinary.draftId, priorId);
  assert.equal(writes.length, 2);
});

test("manual stock and cost updates preserve the operator quantity and never invoke automatic selection", async () => {
  const updates = [];
  const service = load("src/lib/purchaseCyclePreflightDraft.ts", {
    "@/lib/internalChinaMonthlyPurchaseClose": openMonth,
    "@/lib/purchaseRunMode": {
      loadManualPurchaseRun: async () => ({ draftId, cycle: { cycleStartDate: date } }),
    },
    "@/lib/fastPurchaseInternalDraft": {},
    "@/lib/purchaseCyclePreflight": {},
    "@/lib/purchaseCyclePreflightDraftCore": {},
    "@/lib/purchaseDraftQuantityRounding": { normalizePurchaseBundleUnit: () => 5 },
    "@/lib/purchaseCycleDraftRegeneration": {},
    "@/lib/purchaseCycleDraftRegenerationCore": {},
    "@/lib/sourcingBudgetPlan": {},
    "@/lib/internalChinaPurchaseDraft": {
      saveInternalChinaPurchaseDraft: async (id, value) => {
        assert.equal(id, draftId);
        assert.equal(value.lines[0].quantity, undefined);
        assert.equal(value.lines[0].unitPriceCny, 4);
        return { lines: [{ ...value.lines[0], quantity: 10, bundleUnit: 5 }] };
      },
    },
    "@/lib/purchaseDraftStockBands": {
      normalizePurchaseDraftStockBandUpdates: (x) => x,
      storePurchaseDraftStockBands: async (x) => {
        updates.push(x);
        return { savedCount: 1 };
      },
    },
    "@/lib/purchaseDraftDiscontinuations": { normalizePurchaseDraftDiscontinuations: (x) => x },
  });
  const result = await service.recalculatePurchaseCycleDraftInline({
    replaceDraftId: draftId,
    draftEvidenceLines: [{ barcode, quantity: 999, unitPriceCny: 4 }],
    stockBandUpdates: [{ barcode, band: "HIGH" }],
    quantityOverrides: [],
    excludedBarcodes: [],
  });
  assert.equal(updates.length, 1);
  assert.equal(result.manualSelection, true);
  assert.equal(result.draft.draftId, draftId);
  assert.equal(result.addedCount, 0);
  assert.equal(result.changedCount, 0);
});

test("a pending warehouse receipt resumes the original handoff once and verifies the independent SENT readback", async () => {
  const handoff = { draftId, intakeId: "in", outboxId: "out", externalLineId: "", status: "PENDING" };
  const held = { ...choices[0], ...variant, barcode, productName: "파우치", handoff };
  const recovery = { ...plan, allocation: { selected: [] }, reusedConfirmedVariants: [held] };
  const rows = [];
  let confirmations = 0;
  const service = load("src/lib/manualRunSourcing.ts", {
    "@/lib/manualRunSourcingCore": selection,
    "@/lib/purchaseRunMode": {
      loadManualPurchaseRun: async () => ({
        cashLimitKrw: 100000,
        sourcingBudgetPercent: 15,
        cycle: { cycleStartDate: date },
      }),
    },
    "@/lib/purchaseCyclePreflightSpend": {},
    "@/lib/internalChinaMonthlyPurchaseClose": openMonth,
    "@/lib/purchaseCyclePreflightDraftCore": { sourcingBudgetDecisionFingerprint: () => "recovery" },
    "@/lib/chinaOrderLedger": { loadChinaOrderLedger: async () => ({ commitments: rows }) },
    "@/lib/sourcingBudgetPlan": {
      loadSourcingBudgetPlan: async () => recovery,
      confirmSourcingBudgetPlan: async (input) => {
        confirmations++;
        assert.equal(input.targetDraftId, draftId);
        rows.push(commitment);
        Object.assign(handoff, { status: "SENT", externalLineId: draftId + ":" + barcode });
        return { ok: true, status: "COMPLETE", results: [], selectedCount: 0, confirmedCount: 0 };
      },
    },
  });
  const preview = await service.manualRunSourcing(draftId, choices, null);
  assert.equal(confirmations, 0);
  const done = await service.manualRunSourcing(draftId, choices, preview.decision);
  assert.equal(done.committed, true);
  await service.manualRunSourcing(
    draftId,
    choices,
    (await service.manualRunSourcing(draftId, choices, null)).decision,
  );
  assert.equal(confirmations, 1);
});

test("the draft loader opens a recorded empty manual run and blocks order completion until a line exists", async () => {
  const ledger = { commitments: [] };
  const manual = {
    draftId,
    mode: "manual",
    cycle: cycle.inferPurchaseRunCycleBasis({ targetDate: date, drafts: [] }),
    createdAt: date,
  };
  const unusedModules = [
    "../../public/product-launch-tracker-app/lib/supplier-identity.mjs",
    "@/lib/supplierPurchaseGuard",
    "@/lib/internalChinaOrderEvidence",
    "@/lib/purchaseDraftLimits",
    "@/lib/internalChinaPurchaseOrderSpend",
    "@/lib/productDecisionEngine/portfolio",
    "@/lib/productDecisionLiveRefresh",
    "@/lib/purchaseDraftQuantityRounding",
    "@/lib/productLaunchPurchaseMetadata",
    "@/lib/productLaunchPurchaseMetadataCore",
    "@/lib/shopling/shoplingCurrentModelIdentity",
    "@/lib/monthlyPurchasePolicy",
    "@/lib/purchaseSkuCanonicalization",
    "@/lib/internalChinaStockInputPolicy",
  ];
  const service = load("src/lib/internalChinaPurchaseDraft.ts", {
    ...Object.fromEntries(unusedModules.map((name) => [name, {}])),
    "@/lib/purchaseRunMode": { loadManualPurchaseRun: async (id) => (id === draftId ? manual : null) },
    "@/lib/chinaOrderLedger": { loadChinaOrderLedger: async () => ledger },
    "@/lib/supabase/admin": { createSupabaseAdminClient: async () => null },
    "@/lib/purchaseRunCycle": cycle,
    "@/lib/purchaseReplacementDraftLineage": { purchaseReplacementTrustedPayloadRows: () => new Map() },
    "@/lib/purchasePlanningFx": {
      readConsistentPurchasePlanningFx: () => null,
      loadPurchasePlanningFx: async () => null,
    },
    "@/lib/internalChinaDraftQuantityOverride": {
      loadInternalChinaQuantityOverrides: async () => [],
      applyInternalChinaQuantityOverrides: (d) => d,
    },
  });
  const view = await service.loadInternalChinaPurchaseDraft(draftId, { ledger });
  assert.equal(view.manualRun.draftId, draftId);
  assert.equal(view.status, "DRAFT");
  assert.equal(view.lineCount, 0);
  assert.equal(view.cycleStartDate, date);
  await assert.rejects(
    service.loadInternalChinaPurchaseDraft("fast-purchase-draft:" + "1".repeat(20), { ledger }),
    /DRAFT_NOT_FOUND/,
  );
  await assert.rejects(service.markInternalChinaPurchaseDraftOrdered(draftId, {}), /ORDER_EMPTY/);
});
