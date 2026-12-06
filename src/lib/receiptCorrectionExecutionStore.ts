import { prepareDomeSplits, inspectDomeSplit, type SplitAnchor } from "./receiptDomeSplitStore";
import { floorTapeOptions, negativeOptionRefusal, supplierChange, retainedProductCode, supplierReadbackHold, checkSupplierOwners, exactDomeRow, domeRecoveryKind, type SupplierChange } from "./receiptDomeRepair";
import { isSilverMinimumReceipt, isSilverMinimumRow } from "./receiptSilverMinimum";
import { monthlyValidateObservation, monthlyMallPrices } from "./monthlyPriceObservation";
import { retiringDomeAccount, wholesaleFourTarget, type RecoveryMode, domePriceConstraint, domeSupplierCodeIssue, sharedPolicyHold, sharedPolicyScope } from "./receiptSharedPolicy";
import { monthlyDb } from "./monthlyPriceStore";
import { monthlyMonth, purchaseRunDraftId } from "./monthlyPriceCore";
import { correctionBasis } from "./receiptCorrectionPreviewStore";
import { remainingAuditId, remainingPlan } from "./receiptUniverseRemainingStore";
import { equalMotifPolicy, motifListing } from "./receiptMotifPolicy";
import { receiptMarketInUse, unusedReceiptMarketReason, withdrawnReceiptGroup } from "./receiptMarketUsage";
import { inspectStoredProduct } from "./receiptCorrectionPreview";
import type { CorrectionRow } from "./receiptUniverseCorrections";
import { readReceiptMarkets } from "./receiptUniverseMarkets";
import { readReceiptStorefront } from "./receiptMarketObservation";
import {
  ShoplingReadClient,
  shoplingReadConfigFromEnv,
} from "./shopling/shoplingReadClient";
import {
  repairShoplingSupplierCode,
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
  parentId?: string;
  silverMinimum?: true;
  floorTape?: true;
  remaining?: true;
  remainingReviewId?: string;
  supplierReadback?: true;
  splitAnchors?: SplitAnchor[];
  supplierChanges?: Record<string, SupplierChange>;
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
    ...(row && s.remaining && equalMotifPolicy(row) && motifListing(row.link)?.supplier ? {checkLocalSupplier:true} : {}),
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
    supplierReview: p.outcomes.filter(supplierReadbackHold).flatMap(o => {
      const change = s.supplierChanges?.[o.id];
      return change ? [{id:o.id, key:o.key, ...change}] : [];
    }),
  };
}
export type CorrectionView = ReturnType<typeof view>;
function recoverySuffix(mode?: RecoveryMode, auditId?: string) {
  if (mode === "remaining") {
    if (!auditId || !/^[a-f0-9]{64}$/.test(auditId)) throw Error("전 마켓 대조 실행번호를 확인하세요.");
    return ":remaining:" + auditId;
  }
  if (mode === "supplierReadback") return ":supplier-readback-v1";
  if (mode === "splitFloor") return ":split-1m-floor-v1";
  if (mode === "split") return ":split-options-v1";
  if (mode === "supplier") return ":supplier-code-v1";
  if (mode === "silverMinimum") return ":silver-minimum-v1";
  return mode === "wholesale4" ? ":wholesale4-price-v1" : mode === "held" ? ":held-price-v1" : "";
}
async function lookup(db: Db, draftId: string, month: string, recovery?: RecoveryMode, auditId?:string) {
  const q = await db
    .from("commerce_operation_runs")
    .select(fields)
    .eq("operation_type", operation)
    .eq("source_event_id", sourceId(draftId, month) + recoverySuffix(recovery,auditId))
    .maybeSingle();
  if (q.error) throw Error("원장 수정 실행 기록 조회 실패");
  return q.data as Job | null;
}
export async function correctionStatus(id: unknown, cycle: unknown, recovery?: RecoveryMode, auditId?:string) {
  const job = await lookup(
    await monthlyDb(),
    purchaseRunDraftId(id),
      monthlyMonth(cycle), recovery, auditId,
  );
  return job ? view(job) : null;
}
// A4 only edits a code from the finished supplier job. The server owns all before/after values.
export async function localSupplierEdit(input: {
  draftId: unknown; month: unknown; jobId: string; linkId: string; action: "inspect" | "claim";
  ticket?: {id?: string; secret?: string};
}) {
  const draftId = purchaseRunDraftId(input.draftId), month = monthlyMonth(input.month);
  const db = await monthlyDb();
  let job = await lookup(db, draftId, month, "supplier");
  if (!job || job.id!==input.jobId) {
    const found=await db.from("commerce_operation_runs").select(fields).eq("id",input.jobId)
      .eq("operation_type",operation).eq("correlation_id",sourceId(draftId,month)).eq("input_snapshot->>remaining","true").maybeSingle();
    if (found.error || !found.data) throw Error("원래 차시의 잔여 계정 작업 확인 필요");
    job=found.data as Job;
  }
  const runningRow=job.input_snapshot.remaining && job.result_snapshot.phase==="inspect"
    ? job.input_snapshot.rows[job.result_snapshot.index] : undefined;
  const motif=runningRow && runningRow.link.id===input.linkId && equalMotifPolicy(runningRow) ? motifListing(runningRow.link) : undefined;
  if (!motif?.supplier && job.result_snapshot.index!==job.input_snapshot.rows.length)
    throw Error("기존 공급사코드 작업 종료와 차시를 확인하세요.");
  const outcome = job.result_snapshot.outcomes.find(o => o.id === input.linkId && supplierReadbackHold(o));
  const row = motif?.supplier ? runningRow : outcome && job.input_snapshot.rows.find(r => exactDomeRow(r, outcome));
  const saved = motif?.supplier && row ? supplierChange(motif.supplier,row.codes) : job.input_snapshot.supplierChanges?.[input.linkId];
  if (!row || !saved || supplierChange(saved.before, row.codes).after !== saved.after)
    throw Error("기존 보류 기록과 상품코드가 일치하지 않습니다.");
  const key = row.link.key;
  const api = new ShoplingReadClient(shoplingReadConfigFromEnv(process.env));
  const values = await api.readProductsByIds([key], {verifyProductList:true});
  const current = retainedProductCode(values, key);
  const owners = await api.readProductsByPartnerCodes([saved.after], {verifyProductList:true});
  checkSupplierOwners(key, saved, current, owners.filter(p => p.ptn_goods_cd === saved.after));
  const item = {key, group:row.group, before:saved.before, after:saved.after};
  if (current === saved.after) return {...item, state:"confirmed" as const};
  const attempts = job.result_snapshot.localSupplierSaves || [];
  if (attempts.includes(key)) return {...item, state:"pending" as const};
  if (input.action === "inspect") return {...item, state:"ready" as const};
  const basis = await correctionBasis(draftId, month);
  const fresh = basis.eligible.find(r => motif?.supplier ? r.link.id===row.link.id && equalMotifPolicy(r) : exactDomeRow(r, outcome!));
  if (!fresh || correctionPolicyKey(row) !== correctionPolicyKey(fresh))
    throw Error("계정 또는 입고 정책이 변경되어 저장을 보류했습니다.");
  if (motif?.supplier) {
    const links=await readReceiptMarkets(shoplingReadConfigFromEnv(process.env),[key]);
    if (inspectStoredProduct(row,values,links).reason || !await sharedPolicyScope(row,links,readReceiptStorefront))
      throw Error("상품·무늬·도매꾹 계정이 바뀌어 공급사코드 저장 보류");
  }
  await requireCorrectionTurn(sourceId(draftId, month), input.ticket);
  // CAS before native click. Never grant a second save after timeout, refresh or another operator.
  const p = job.result_snapshot;
  const claim = await db.from("commerce_operation_runs").update({
    result_snapshot: {...p, version:p.version + 1, localSupplierSaves:[...attempts, key]},
  }).eq("id",job.id).eq("result_snapshot->>version",String(p.version)).select("id");
  if (claim.error || !Array.isArray(claim.data) || claim.data.length !== 1)
    throw Error("기존 저장 시도를 먼저 확인하세요.");
  return {...item, state:"permitted" as const};
}

export async function hasCorrectionReceipt(id: unknown, cycle: unknown, token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return false;
  const db = await monthlyDb();
  for (const recovery of [undefined, "held", "wholesale4", "silverMinimum", "supplier", "supplierReadback", "split","splitFloor"] as const) {
    const job = await lookup(db, purchaseRunDraftId(id), monthlyMonth(cycle), recovery);
    if (!job) continue;
    const progress = job.result_snapshot;
    if ([progress, ...progress.outcomes].some(item => item.receipts.some(receipt => receipt.token === token))) return true;
  }
  const source = sourceId(purchaseRunDraftId(id),monthlyMonth(cycle));
  for (let offset=0; ; offset+=25) {
    const batch = await db.from("commerce_operation_runs").select("result_snapshot")
      .eq("operation_type",operation).eq("correlation_id",source).eq("input_snapshot->>remaining","true")
      .order("id").range(offset,offset+24);
    if (batch.error || !Array.isArray(batch.data)) throw Error("잔여 계정 송신 영수증 조회 실패");
    if (batch.data.some(({result_snapshot:p}:{result_snapshot:Progress}) =>
      [p,...p.outcomes].some(o=>o.receipts.some(r=>r.token===token)))) return true;
    if (batch.data.length<25) break;
  }
  return false;
}
async function update(db: Db, j: Job, next: Progress) {
  const p = { ...next, version: j.result_snapshot.version + 1 };
  const done = p.index === j.input_snapshot.rows.length;
  const result = await db
    .from("commerce_operation_runs")
    .update({
      result_snapshot: p,
      status: done
        ? p.outcomes.every((o) => o.result === "반영 확인" || o.result === "샵플링 송신 확인")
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
export async function correctionCanonical(virtualId: string, cycle: unknown, supportsMinimum = false) {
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
  if (j.input_snapshot.silverMinimum && !supportsMinimum) throw Error("은세척천 수량 복원 기능이 있는 A21 확장을 설치하세요.");
  const v = view(j);
  return {
    scope: j.id,
    verifiedFlow: true,
    ...(j.input_snapshot.silverMinimum ? { silverMinimum: true } : {}),
    serialActive: !!v.batch,
    priorTransmission: false,
    done: v.done,
    next: v.batch?.stage,
    serial: v.batch ? { batch: v.batch, owner: v.owner } : null,
  };
}
function pendingSharedRows(parent: Job | null) {
  if (!parent || parent.result_snapshot.index !== parent.input_snapshot.rows.length)
    throw Error("원래 송신 작업 종료 후 보류 대상을 확인하세요.");
  const held = new Set(parent.result_snapshot.outcomes.filter(o =>
    o.result === "확인 필요" && !o.marketChecked && !o.receipts.length &&
    o.reason === sharedPolicyHold).map(o => o.id));
  return parent.input_snapshot.rows.filter(r => held.has(r.link.id));
}
function silverTargets(parent: Job | null, draftId: string, month: string) {
  if (month !== "2026-11" || draftId !== "fast-purchase-draft:5cabcbeeffd1b884a074" ||
      !parent || parent.result_snapshot.index !== parent.input_snapshot.rows.length ||
      !parent.result_snapshot.outcomes.some(isSilverMinimumReceipt)) return [];
  return parent.input_snapshot.rows.filter(isSilverMinimumRow);
}
async function supplierPlan(parent: Job | null, basis: Awaited<ReturnType<typeof correctionBasis>>, readback = false) {
  if (!parent || parent.result_snapshot.index !== parent.input_snapshot.rows.length) throw Error("기존 송신 결과 확인 필요");
  const rejected = parent.result_snapshot.outcomes.filter(o => readback ? supplierReadbackHold(o) : domeRecoveryKind(o) === "supplier");
  const api = new ShoplingReadClient(shoplingReadConfigFromEnv(process.env));
  const products = await api.readProductsByIds(rejected.map(o => o.key), {verifyProductList:true});
  const changes: Record<string, SupplierChange> = {};
  const held: {key:string; reason:string}[] = [];
  for (const o of rejected) {
    try {
      const old = parent.input_snapshot.rows.find(r => exactDomeRow(r,o));
      const fresh = basis.eligible.find(r => exactDomeRow(r,o));
      if (!old || !fresh || correctionPolicyKey(old) !== correctionPolicyKey(fresh)) throw Error("입고 정책 또는 계정 변경");
      const current = retainedProductCode(products.filter(p => String(p.goods_key) === o.key), o.key);
      const prior = parent.input_snapshot.supplierChanges?.[o.id];
      const change = supplierChange(readback && prior ? prior.before : current, fresh.codes);
      if (readback && (!prior || prior.after !== change.after || current !== change.after))
        throw Error("샵플링에서 자사상품코드 수정 후 원장 재조회 필요");
      changes[o.id] = change;
    } catch (e) { held.push({key:o.key, reason:message(e)}); }
  }
  const proposed = Object.entries(changes);
  const owners = await api.readProductsByPartnerCodes(proposed.map(([,v])=>v.after), {verifyProductList:true});
  for (const [id,c] of proposed) {
    const key = rejected.find(o => o.id === id)!.key;
    try {
      if (proposed.some(([other,x]) => other !== id && x.after === c.after)) throw Error("새 자사상품코드 중복");
      checkSupplierOwners(key,c,readback ? c.after : c.before,owners.filter(p => p.ptn_goods_cd === c.after));
    } catch (e) { delete changes[id]; held.push({key,reason:message(e)}); }
  }
  return {changes, held};
}
async function splitAnchorsFor(draftId:string, month:string, mode:RecoveryMode) {
  const anchors=await prepareDomeSplits(draftId,month);
  if(mode!=="splitFloor") return anchors;
  const original=await lookup(await monthlyDb(),draftId,month,"split");
  if(!original || original.result_snapshot.index!==original.input_snapshot.rows.length) throw Error("전용 코드의 첫 송신 결과 확인 필요");
  return anchors.filter(a=>original.result_snapshot.outcomes.some(o=>o.id===a.row.link.id && o.account===a.row.link.account &&
    original.input_snapshot.rows.some(r=>r.link.id===o.id && r.link.key===o.key && r.name.includes("줄자") && r.details.some(d=>(d.targetSurcharge??0)<0)) && negativeOptionRefusal(o)));
}
function inRecoveryLane(row: CorrectionRow, mode: RecoveryMode) {
  return mode === "held" || wholesaleFourTarget(row);
}
export async function sharedRecoveryPlan(id: unknown, cycle: unknown, recovery: RecoveryMode = "held") {
  const draftId = purchaseRunDraftId(id), month = monthlyMonth(cycle);
  const parent = await lookup(await monthlyDb(), draftId, month);
  if (recovery === "split" || recovery === "splitFloor") {
    const b = await correctionBasis(draftId, month);
    const anchors = await splitAnchorsFor(draftId,month,recovery);
    const ids:string[]=[], held:{key:string;reason:string}[]=[];
    for(const a of anchors) {
      const inspection=await inspectDomeSplit(a);
      const fresh=b.eligible.find(r=>r.link.id===a.row.link.id);
      if(inspection.state==="ready" && fresh && correctionPolicyKey(fresh)===correctionPolicyKey(a.row)) ids.push(a.row.link.id);
      else held.push({key:a.row.link.key,reason:"정책 또는 도매꾹 전용 연결 확인 필요"});
    }
    if(held.length) return {draftId,month,revision:b.revision,ids:[],held};
    return {draftId,month,revision:b.revision,ids,held};
  }
  if (recovery === "supplier" || recovery === "supplierReadback") {
    const basis = await correctionBasis(draftId, month);
    const readback = recovery === "supplierReadback";
    const prior = readback ? await lookup(await monthlyDb(),draftId,month,"supplier") : parent;
    const { changes, held } = await supplierPlan(prior, basis, readback);
    return {draftId, month, revision:basis.revision, ids:readback && held.length ? [] : Object.keys(changes), held};
  }
  if (recovery === "silverMinimum") {
    const basis = await correctionBasis(draftId, month);
    const fresh = basis.eligible.filter(isSilverMinimumRow);
    const prior = silverTargets(parent, draftId, month);
    const eligible = prior.length === 1 && fresh.length === 1 && correctionPolicyKey(prior[0]) === correctionPolicyKey(fresh[0]);
    return { draftId, month, revision:basis.revision, ids:eligible ? [fresh[0].link.id] : [], held:[] };
  }
  const assigned = await lookup(await monthlyDb(), draftId, month, recovery === "held" ? "wholesale4" : "held");
  if (recovery === "wholesale4" && (!assigned || assigned.result_snapshot.index !== assigned.input_snapshot.rows.length))
    throw Error("기존 보류 작업 종료 후 남은 계정을 대조하세요.");
  const pending = pendingSharedRows(parent).filter(r => inRecoveryLane(r, recovery) && !assigned?.input_snapshot.rows.some(a => a.link.id === r.link.id));
  const basis = await correctionBasis(draftId, month);
  const config = shoplingReadConfigFromEnv(process.env);
  const ids: string[] = [], held: {key: string; reason: string}[] = [];
  for (let i = 0; i < pending.length; i += 4) {
    const batch = pending.slice(i, i + 4);
    const keys = [...new Set(batch.map(r => r.link.key))];
    const [links, variants] = await Promise.all([
      readReceiptMarkets(config, keys),
      new ShoplingReadClient(config).readProductsByIds(keys, { verifyProductList: true }),
    ]);
    const checks = await Promise.all(batch.map(async row => {
      const fresh = basis.eligible.find(r => r.link.id === row.link.id);
      if (!fresh || correctionPolicyKey(fresh) !== correctionPolicyKey(row)) return "최신 입고·정책가 재대조 필요";
      if (!await sharedPolicyScope(row, links, readReceiptStorefront)) return sharedPolicyHold;
      const product = variants.filter(p => String(p.goods_key) === row.link.key);
      const stored = inspectStoredProduct(row, product, links);
      if (stored.reason || stored.parent !== "판매중") return stored.reason || "상품 판매상태 재확인 필요";
      const market = await readReceiptStorefront(row.link);
      const issue = domeSupplierCodeIssue(row, product) || domePriceConstraint(row, market);
      if (issue) return issue;
      if (!market.onSale || market.state !== "observed" || market.pack !== row.pack || !market.base ||
          stored.options.some(o => o.saved !== o.target || o.state !== "판매중") ||
          policyMarketResult({ ...row, target: market.base }, market))
        return "실제 마켓 판매상태·구성·옵션 재확인 필요";
      return "";
    }));
    batch.forEach((r, index) => checks[index] ? held.push({key: r.link.key, reason: checks[index]}) : ids.push(r.link.id));
  }
  return { draftId, month, revision: basis.revision, ids, held };
}
type RequestBody = {
  range?: "waiting"|"cycle"|"ledger";
  auditId?: string;
  mode?: RecoveryMode;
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
function checkActiveGoods(products: Record<string,unknown>[]) {
  if (products.some(p=>withdrawnReceiptGroup(p.prod_group) || p.sale_status==="Z" || p.sale_status==="E"))
    throw new CorrectionHold("삭제 또는 운영 제외 상품그룹 · 송신 제외");
}
async function liveDecision(
  s: Scope,
  row: CorrectionRow,
  observation: unknown,
) {
  if (!receiptMarketInUse(row.link.mall)) throw new CorrectionHold(unusedReceiptMarketReason);
  if (retiringDomeAccount(row.link)) throw new CorrectionHold("도매5 삭제 예정 계정 · 송신 제외");
  const config = shoplingReadConfigFromEnv(process.env),
    key = row.link.key;
  if (s.silverMinimum) {
    if (!isSilverMinimumRow(row)) throw new CorrectionHold("은세척천 연동 확인 필요");
    const [basis, products, links] = await Promise.all([correctionBasis(s.draftId,s.month),
      new ShoplingReadClient(config).readProductsByIds([key], {verifyProductList:true}),
      readReceiptMarkets(config,[key])]);
    checkActiveGoods(products);
    const fresh = basis.eligible.filter(isSilverMinimumRow);
    const stored = inspectStoredProduct(row, products, links);
    const prices = monthlyMallPrices(monthlyValidateObservation(observation,key),row.link.mall);
    if (fresh.length !== 1 || correctionPolicyKey(fresh[0]) !== correctionPolicyKey(row) ||
        stored.reason || stored.parent !== "판매중" || stored.options.length ||
        prices.sellPrice !== 80 || prices.consumerPrice !== 160)
      throw new CorrectionHold("은세척천 정책·연동 또는 샵플링 저장가 80원·소비자가 160원 확인 필요");
    return { edits:[], stages:["price"] } as ReturnType<typeof correctionDecision>;
  }
  const [basis, products, links, market] = await Promise.all([
    correctionBasis(s.draftId, s.month),
    new ShoplingReadClient(config).readProductsByIds([key], {
      verifyProductList: true,
    }),
    readReceiptMarkets(config, [key]),
    readReceiptStorefront(row.link),
  ]);
  checkActiveGoods(products);
  const isolated = s.splitAnchors?.find(a=>a.row.link.id===row.link.id);
  if (s.splitAnchors) {
    const fresh=basis.eligible.find(r=>r.link.id===row.link.id);
    if(!isolated || !fresh || correctionPolicyKey(isolated.row)!==correctionPolicyKey(fresh))
      throw new CorrectionHold("분리 승인 시점의 입고 정책을 다시 확인하세요.");
    const verified=await inspectDomeSplit(isolated);
    if(verified.state!=="ready" || !verified.row || correctionPolicyKey(s.floorTape ? floorTapeOptions(verified.row) : verified.row)!==correctionPolicyKey(row) ||
       links.length!==1 || links[0].id!==row.link.id) throw new CorrectionHold("도매꾹 전용 연결 또는 원본 보존 확인 필요");
  } else if (basis.revision !== s.revision) {
    const fresh = basis.eligible.find((r) => r.link.id === row.link.id);
    if (!fresh || correctionPolicyKey(fresh) !== correctionPolicyKey(row))
      throw new CorrectionHold("입고 또는 가격 정책 변경 · 새 대조 필요");
  }
  if (market.holdMarket) throw Error("마켓 조회 연결을 다시 확인하세요.");
  const stored = inspectStoredProduct(row, products, links);
  let result: ReturnType<typeof correctionDecision>;
  try {
    result = correctionDecision(row, stored, observation, market, !!isolated);
  } catch (error) {
    throw new CorrectionHold(message(error));
  }
  if (isolated) return result;
  if (s.remaining && links.some(l => l.id !== row.link.id) &&
      result.edits.some(e => e.kind === "parent" || e.kind === "option"))
    throw new CorrectionHold("다른 계정과 공유하는 상품·옵션 원장 변경 범위 확인 필요");
  if (s.supplierChanges) {
    const change = s.supplierChanges[row.link.id];
    if (!change || !await sharedPolicyScope(row,links,readReceiptStorefront)) throw new CorrectionHold("도매꾹 송신 계정과 그룹 확인 필요");
    if (result.edits.some(e=>e.kind === "option" || e.kind === "parent") && links.some(l=>l.id !== row.link.id))
      throw new CorrectionHold("공유 옵션·판매상태 변경이 필요해 다른 마켓 보호");
    const current = retainedProductCode(products,key);
    const owners = await new ShoplingReadClient(config).readProductsByPartnerCodes([change.after], {verifyProductList:true});
    try { checkSupplierOwners(key, change, current, owners); } catch(e) { throw new CorrectionHold(message(e)); }
    if (s.supplierReadback && current !== change.after) throw new CorrectionHold("샵플링에서 수정한 자사상품코드 재확인 필요");
    if (current === change.before) result.edits.unshift({kind:"supplier", ...change});
    return result;
  }
  const codeIssue = domeSupplierCodeIssue(row, products);
  if (codeIssue && (result.stages.length || result.edits.length)) throw new CorrectionHold(codeIssue);
  const unresolvedPeer = links.some(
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
    );
  if ((s.parentId || (unresolvedPeer && result.edits.some(e => e.kind === "price"))) &&
      !await sharedPolicyScope(row, links, readReceiptStorefront))
    throw new CorrectionHold(sharedPolicyHold);
  if (s.parentId) {
    if (result.edits.some(e => e.kind !== "price") || result.stages.some(stage => stage !== "price"))
      throw new CorrectionHold("판매상태·옵션 변경도 필요해 가격 전용 송신 보류");
  }
  return result;
}
async function applyEdit(row: CorrectionRow, e: Edit, isolated=false) {
  if (e.kind === "supplier") return repairShoplingSupplierCode(row.link.key, e.before, e.after);
  if (e.kind === "parent")
    return ensureMonthlyShoplingSaleStatus(row.link.key, "B");
  if (e.kind === "option")
    return correctReceiptOption(
      row.link.key,
      e.id,
      e.code,
      { state: e.state, amount: e.saved },
      { amount: e.amount, status: e.status },
      isolated ? row.target ?? undefined : undefined,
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
  const recovery = body.mode;
  await requireCorrectionTurn(source, body.ticket);
  let j = await lookup(db, id, month, recovery,body.auditId);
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
    const parent = recovery && recovery!=="remaining" ? await lookup(db, id, month, recovery === "supplierReadback" ? "supplier" : undefined) : null;
    let splitAnchors: SplitAnchor[] | undefined;
    let supplierChanges: Record<string, SupplierChange> | undefined;
    let remainingReviewId: string | undefined;
    if (recovery==="remaining") {
      const range = body.range === "ledger" ? "ledger" : body.range === "cycle" || (!body.range && body.auditId === remainingAuditId(b.scope.auditId,"cycle")) ? "cycle" : "waiting";
      const plan = await remainingPlan(id,month,b,range);
      if (plan.active || plan.auditId!==body.auditId || ids.length!==plan.ids.length || plan.ids.some(i=>!selected.has(i)))
        throw Error("대조 이후 송신 이력 또는 대상이 변경됐습니다. 잔여 상품을 다시 대조하세요.");
      remainingReviewId = plan.reviewId;
    } else if(recovery==="split" || recovery==="splitFloor") {
      splitAnchors=await splitAnchorsFor(id,month,recovery);
      if(!splitAnchors.length || splitAnchors.length!==rows.length) throw Error("전용 코드 전체 연결 확인 필요");
      for(const [i,original] of rows.entries()){
        const a=splitAnchors.find(x=>x.row.link.id===original.link.id);
        if(!a || correctionPolicyKey(a.row)!==correctionPolicyKey(original)) throw Error("원본 정책 변경");
        const check=await inspectDomeSplit(a);
        if(check.state!=="ready" || !check.row) throw Error("도매꾹 전용 코드 연결 재조회 필요");
        rows[i]=recovery==="splitFloor"?floorTapeOptions(check.row):check.row;
      }
    } else if (recovery === "supplier" || recovery === "supplierReadback") {
      const plan = await supplierPlan(parent,b,recovery === "supplierReadback");
      if (recovery === "supplierReadback" && plan.held.length) throw Error("보류된 자사상품코드를 모두 수정한 뒤 원장을 다시 확인하세요.");
      if (ids.length !== Object.keys(plan.changes).length || ids.some(id => !Object.hasOwn(plan.changes,id))) throw Error("공급사상품코드 수정 대상이 변경되었습니다.");
      supplierChanges = plan.changes;
    } else if (recovery === "silverMinimum") {
      const old = silverTargets(parent,id,month);
      if (old.length !== 1 || rows.length !== 1 || !isSilverMinimumRow(rows[0]) ||
          correctionPolicyKey(rows[0]) !== correctionPolicyKey(old[0])) throw Error("기존 은세척천 최소금액 거절 영수증과 최신 정책이 필요합니다.");
    } else if (recovery) {
      const assigned = await lookup(db, id, month, recovery === "held" ? "wholesale4" : "held");
      if (recovery === "wholesale4" && (!assigned || assigned.result_snapshot.index !== assigned.input_snapshot.rows.length))
        throw Error("기존 보류 작업 종료 후 남은 계정을 대조하세요.");
      const allowed = pendingSharedRows(parent).filter(r => inRecoveryLane(r, recovery) && !assigned?.input_snapshot.rows.some(a => a.link.id === r.link.id));
      if (rows.some(r => !allowed.some(old => correctionPolicyKey(old) === correctionPolicyKey(r))))
        throw Error("원래 작업에서 송신 전 보류한 정책가만 처리할 수 있습니다.");
    }
    const scope: Scope = { draftId: id, month, revision: b.revision, rows, ...(recovery==="remaining"?{remaining:true as const,remainingReviewId}:{}), ...(recovery==="splitFloor"?{floorTape:true}:{}), ...(splitAnchors ? {splitAnchors} : {}), ...(recovery==="supplierReadback"?{supplierReadback:true}:{}), ...(supplierChanges ? {supplierChanges} : {}), ...(parent ? { parentId: parent.id } : {}), ...(recovery === "silverMinimum" ? {silverMinimum:true} : {}) };
    const ins = await db.from("commerce_operation_runs").upsert(
      {
        operation_type: operation,
        status: "RUNNING",
        source: "ops-center",
        source_event_id: source + recoverySuffix(recovery,body.auditId),
        correlation_id: source,
        input_snapshot: scope,
        result_snapshot: initialProgress(),
      },
      { onConflict: "source_event_id", ignoreDuplicates: true },
    );
    if (ins.error) throw Error("원장 수정 시작 기록 실패");
    j = await lookup(db, id, month, recovery,body.auditId);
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
      await applyEdit(row, edit, !!s.splitAnchors);
    } catch (error) {
      if (edit.kind === "supplier") {
        const cause = error instanceof Error ? error.message : "";
        const note = cause === "자사상품코드 변경 전 원장 불일치" ? "API 호출 전 원래 코드 불일치" :
          cause === "MONTHLY_PRICE_WRITE_ACK_UNVERIFIED" ? "샵플링 상품수정 API의 정상 응답 미확인" :
          cause === "자사상품코드 저장 결과 재조회 필요" ? "샵플링 상품수정 API 응답 실패" : "API 조회 또는 저장 응답 확인 필요";
        return view(await update(db, claimed, {...claimed.result_snapshot,writeNote:note}));
      }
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
    if (s.silverMinimum && (body.receipt.minimum?.template !== "11344" ||
        body.receipt.minimum.original !== 50 || body.receipt.minimum.sent !== 63 ||
        body.receipt.minimum.restored !== 50)) throw Error("샵플링 기본설정 50개 복원 재조회 대기");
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
    if (s.silverMinimum) return save(finishLink(row,next,"샵플링 송신 확인","샵플링 원래 결과창 성공 · 기본설정 50개 복원 확인"));
    return save({
      ...next,
      phase: next.receipts.length === p.stages.length ? "market" : "send",
    });
  }
  throw Error("원래 송신 결과를 확인하세요.");
}
