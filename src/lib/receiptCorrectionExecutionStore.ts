import { monthlyDb } from "./monthlyPriceStore";
import { monthlyMonth, purchaseRunDraftId } from "./monthlyPriceCore";
import { correctionBasis } from "./receiptCorrectionPreviewStore";
import { inspectStoredProduct } from "./receiptCorrectionPreview";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import { readReceiptMarkets } from "./receiptUniverseMarkets";
import { readReceiptStorefront } from "./receiptMarketObservation";
import {
  ShoplingReadClient,
  shoplingReadConfigFromEnv,
} from "./shopling/shoplingReadClient";
import {
  ensureMonthlyShoplingSaleStatus,
  writeMonthlyShoplingPrice,
} from "./monthlyPriceShopling";
import { correctReceiptOption } from "./shopling/shoplingOptionStatus";
import { requireCorrectionTurn } from "./shoplingCardQueueStore";
import { validateBatchReceipt, type SerialReceipt } from "./receiptSerialFlow";
import {
  batchFor,
  correctionDecision,
  correctionPolicyKey,
  editId,
  finishLink,
  initialProgress,
  policyMarketResult,
  stages,
  type Edit,
  type Progress,
} from "./receiptCorrectionExecution";

const operation = "RECEIPT_POLICY_CORRECTION";
type Scope = {
  draftId: string;
  month: string;
  revision: string;
  rows: CorrectionRow[];
};
type Job = { id: string; input_snapshot: Scope; result_snapshot: Progress };
type Db = Awaited<ReturnType<typeof monthlyDb>>;
const fields = "id,input_snapshot,result_snapshot";
const sourceId = (id: string, month: string) =>
  "receipt-correction:" + id + ":" + month;
const message = (e: unknown) =>
  e instanceof Error
    ? e.message.split(/https?:\/\//)[0].slice(0, 170)
    : "원장 조회 확인 필요";
function view(j: Job) {
  const p = j.result_snapshot,
    s = j.input_snapshot,
    row = s.rows[p.index];
  return {
    id: j.id,
    version: p.version,
    index: p.index,
    total: s.rows.length,
    phase: p.phase,
    done: !row,
    key: row?.link.key,
    idLink: row?.link.id,
    name: row?.name,
    market: row?.market,
    until: p.until,
    owner: p.permit,
    stageResults: stages.map((stage) => {
      const receipts = [...p.outcomes, p].flatMap((o) =>
        o.receipts.filter((_, i) => o.stages[i] === stage),
      );
      return {
        stage,
        confirmed: receipts.length,
        rejected: receipts.filter((r) =>
          r.rows.some((x) => x.outcome === "failure"),
        ).length,
      };
    }),
    batch: row && p.phase === "send" ? batchFor(j.id, row, p) : null,
    outcomes: p.outcomes,
  };
}
export type CorrectionView = ReturnType<typeof view>;
async function lookup(db: Db, draftId: string, month: string) {
  const q = await db
    .from("commerce_operation_runs")
    .select(fields)
    .eq("operation_type", operation)
    .eq("source_event_id", sourceId(draftId, month))
    .maybeSingle();
  if (q.error) throw Error("원장 수정 실행 기록 조회 실패");
  return q.data as Job | null;
}
export async function correctionStatus(id: unknown, cycle: unknown) {
  const job = await lookup(
    await monthlyDb(),
    purchaseRunDraftId(id),
    monthlyMonth(cycle),
  );
  return job ? view(job) : null;
}
export async function hasCorrectionReceipt(id: unknown, cycle: unknown, token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  const job = await lookup(await monthlyDb(), purchaseRunDraftId(id), monthlyMonth(cycle));
  if (!job) return false;
  const progress = job.result_snapshot;
  return [progress, ...progress.outcomes].some(item => item.receipts.some(receipt => receipt.token === token));
}
async function update(db: Db, j: Job, next: Progress) {
  const p = { ...next, version: j.result_snapshot.version + 1 };
  const done = p.index === j.input_snapshot.rows.length;
  const result = await db
    .from("commerce_operation_runs")
    .update({
      result_snapshot: p,
      status: done
        ? p.outcomes.every((o) => o.result === "반영 확인")
          ? "SUCCEEDED"
          : "AWAITING_APPROVAL"
        : "RUNNING",
      ...(done ? { finished_at: new Date().toISOString() } : {}),
    })
    .eq("id", j.id)
    .eq("result_snapshot->>version", String(j.result_snapshot.version))
    .select(fields);
  if (result.error || !Array.isArray(result.data) || result.data.length !== 1)
    throw Error("실행 기록이 변경되었습니다. 기존 기록에서 이어가세요.");
  return result.data[0] as Job;
}
export async function correctionCanonical(virtualId: string, cycle: unknown) {
  const month = monthlyMonth(cycle),
    id = virtualId.slice("receipt-correction:".length);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("원장 수정 실행번호 확인 필요");
  const db = await monthlyDb();
  const res = await db
    .from("commerce_operation_runs")
    .select(fields)
    .eq("operation_type", operation)
    .eq("id", id)
    .maybeSingle();
  const j = res.data as Job | null;
  if (res.error || !j || j.input_snapshot.month !== month)
    throw Error("원장 수정 차시 확인 필요");
  const v = view(j);
  return {
    scope: j.id,
    verifiedFlow: true,
    serialActive: !!v.batch,
    priorTransmission: false,
    done: v.done,
    next: v.batch?.stage,
    serial: v.batch ? { batch: v.batch, owner: v.owner } : null,
  };
}
type RequestBody = {
  draftId: string;
  month: string;
  action: string;
  revision?: string;
  ids?: string[];
  version?: number;
  observation?: unknown;
  linkId?: string;
  ticket?: { id?: string; secret?: string };
  owner?: string;
  token?: string;
  receipt?: SerialReceipt;
};
class CorrectionHold extends Error {}
async function liveDecision(
  s: Scope,
  row: CorrectionRow,
  observation: unknown,
) {
  const config = shoplingReadConfigFromEnv(process.env),
    key = row.link.key;
  const [basis, products, links, market] = await Promise.all([
    correctionBasis(s.draftId, s.month),
    new ShoplingReadClient(config).readProductsByIds([key], {
      verifyProductList: true,
    }),
    readReceiptMarkets(config, [key]),
    readReceiptStorefront(row.link),
  ]);
  if (basis.revision !== s.revision) {
    const fresh = basis.eligible.find((r) => r.link.id === row.link.id);
    if (!fresh || correctionPolicyKey(fresh) !== correctionPolicyKey(row))
      throw new CorrectionHold("입고 또는 가격 정책 변경 · 새 대조 필요");
  }
  if (market.holdMarket) throw Error("마켓 조회 연결을 다시 확인하세요.");
  const stored = inspectStoredProduct(row, products, links);
  let result: ReturnType<typeof correctionDecision>;
  try {
    result = correctionDecision(row, stored, observation, market);
  } catch (error) {
    throw new CorrectionHold(message(error));
  }
  if (
    result.edits.some((e) => e.kind === "price") &&
    links.some(
      (l) =>
        l.mall === row.link.mall &&
        !(
          s.rows.some(
            (r) =>
              r.link.id === l.id &&
              r.link.key === key &&
              r.link.account === l.account &&
              r.link.code === l.code &&
              r.target === row.target,
          ) &&
          basis.eligible.some(
            (r) => r.link.id === l.id && r.target === row.target,
          )
        ),
    )
  )
    throw new CorrectionHold(
      "저장가를 공유하는 다른 마켓 계정의 정책가 확인 필요",
    );
  return result;
}
async function applyEdit(row: CorrectionRow, e: Edit) {
  if (e.kind === "parent")
    return ensureMonthlyShoplingSaleStatus(row.link.key, "B");
  if (e.kind === "option")
    return correctReceiptOption(
      row.link.key,
      e.id,
      e.code,
      { state: e.state, amount: e.saved },
      { amount: e.amount, status: e.status },
    );
  return writeMonthlyShoplingPrice(
    row.link.key,
    {
      kind: "MALL_PRICE",
      mallKey: row.link.mall,
      before: e.before,
      target: { ...e.before, sellPrice: e.target, consumerPrice: e.target * 2 },
      consumerPolicy: "DOUBLE_MALL_SELL_PRICE",
    },
    true,
  );
}
export async function correctionAction(body: RequestBody) {
  const id = purchaseRunDraftId(body.draftId),
    month = monthlyMonth(body.month),
    db = await monthlyDb(),
    source = sourceId(id, month);
  await requireCorrectionTurn(source, body.ticket);
  let j = await lookup(db, id, month);
  if (body.action === "start") {
    if (j) return view(j);
    const b = await correctionBasis(id, month),
      ids = body.ids;
    if (
      !ids?.length ||
      new Set(ids).size !== ids.length ||
      b.revision !== body.revision
    )
      throw Error("송신 전 미리보기를 다시 확인하세요.");
    const selected = new Set(ids),
      rows = b.eligible.filter((r) => selected.has(r.link.id));
    if (rows.length !== ids.length)
      throw Error("미리보기 범위 밖의 상품이 포함됐습니다.");
    const scope: Scope = { draftId: id, month, revision: b.revision, rows };
    const ins = await db.from("commerce_operation_runs").upsert(
      {
        operation_type: operation,
        status: "RUNNING",
        source: "ops-center",
        source_event_id: source,
        correlation_id: source,
        input_snapshot: scope,
        result_snapshot: initialProgress(),
      },
      { onConflict: "source_event_id", ignoreDuplicates: true },
    );
    if (ins.error) throw Error("원장 수정 시작 기록 실패");
    j = await lookup(db, id, month);
    if (!j) throw Error("시작 기록을 다시 확인하세요.");
    return view(j);
  }
  if (!j) throw Error("먼저 송신 전 미리보기에서 실행하세요.");
  const s = j.input_snapshot,
    p = j.result_snapshot,
    row = s.rows[p.index];
  if (p.version !== body.version) return view(j);
  const save = async (next: Progress) => view(await update(db, j!, next));
  if (!row && body.action === "recheck") {
    const i = p.outcomes.findIndex(
      (o) =>
        o.id === body.linkId && o.result === "확인 필요" && o.marketChecked,
    );
    const target = s.rows.find((r) => r.link.id === body.linkId);
    if (i < 0 || !target) throw Error("마켓 반영 재조회 대상 확인 필요");
    const observed = await readReceiptStorefront(target.link);
    const reason = policyMarketResult(target, observed);
    const outcomes = [...p.outcomes];
    outcomes[i] = {
      ...outcomes[i],
      observed,
      result: reason ? "확인 필요" : "반영 확인",
      reason: reason || "마켓 가격·판매상태 재조회 완료",
    };
    return save({ ...p, outcomes });
  }
  if (!row) return view(j);
  if (body.action === "market" && p.phase === "market") {
    const observed = await readReceiptStorefront(row.link),
      reason = policyMarketResult(row, observed);
    return save(
      finishLink(
        row,
        p,
        reason ? "확인 필요" : "반영 확인",
        reason || "마켓 가격·판매상태 대조 완료",
        observed,
      ),
    );
  }
  if (
    body.action === "inspect" &&
    (p.phase === "inspect" || p.phase === "writing")
  ) {
    if (p.phase === "writing" && Date.now() < (p.until ?? 0)) return view(j);
    let decision: Awaited<ReturnType<typeof liveDecision>>;
    try {
      decision = await liveDecision(s, row, body.observation);
    } catch (error) {
      if (!(error instanceof CorrectionHold)) throw error;
      return save(finishLink(row, p, "확인 필요", message(error)));
    }
    const next = {
      ...p,
      stages: stages.filter(
        (stage) => p.stages.includes(stage) || decision.stages.includes(stage),
      ),
    };
    const edit = decision.edits[0];
    if (!edit)
      return save({
        ...next,
        phase: next.stages.length ? "send" : "market",
        until: undefined,
      });
    const key = editId(edit);
    if (p.attempts.includes(key) && Date.now() < (p.settleDeadline ?? 0))
      return save({
        ...next,
        phase: "writing",
        until: Math.min(p.settleDeadline!, Date.now() + 3000),
      });
    if (p.attempts.includes(key))
      return save(
        finishLink(
          row,
          next,
          "확인 필요",
          "저장 시도 후 원장 재조회 불일치 · " + key,
        ),
      );
    // Persist intent before I/O. An interrupted call may only read its result on recovery.
    const claimed = await update(db, j, {
      ...next,
      phase: "writing",
      attempts: [...p.attempts, key],
      settleDeadline: undefined,
      until: Date.now() + 125000,
    });
    try {
      await applyEdit(row, edit);
    } catch {
      return view(claimed);
    }
    return view(
      await update(db, claimed, {
        ...claimed.result_snapshot,
        phase: "inspect",
        until: undefined,
        settleDeadline: Date.now() + 20000,
      }),
    );
  }
  if (p.phase !== "send" || !body.owner || !/^[0-9a-f-]{36}$/.test(body.owner))
    throw Error("현재 송신 단계가 다릅니다.");
  const batch = batchFor(j.id, row, p);
  if (body.token !== batch.token) throw Error("원래 송신 대상과 다릅니다.");
  if (body.action === "permit") {
    if (p.permit && p.permit !== body.owner)
      throw Error("원래 실행한 브라우저에서 이어가세요.");
    if (p.permit) return view(j);
    try {
      const d = await liveDecision(s, row, body.observation);
      if (d.edits.length)
        throw new CorrectionHold("송신 직전 원장 저장값 불일치");
    } catch (error) {
      if (!(error instanceof CorrectionHold)) throw error;
      return save(finishLink(row, p, "확인 필요", message(error)));
    }
    return save({ ...p, permit: body.owner });
  }
  if (body.action === "receipt" && p.permit === body.owner && body.receipt) {
    validateBatchReceipt(batch, body.receipt);
    const receipt = body.receipt,
      next = { ...p, permit: undefined, receipts: [...p.receipts, receipt] };
    const failed = receipt.rows.find((r) => r.outcome === "failure");
    if (failed)
      return save(
        finishLink(
          row,
          next,
          "마켓 거절",
          failed.reason || "원래 송신창에서 마켓 거절",
        ),
      );
    return save({
      ...next,
      phase: next.receipts.length === p.stages.length ? "market" : "send",
    });
  }
  throw Error("원래 송신 결과를 확인하세요.");
}
