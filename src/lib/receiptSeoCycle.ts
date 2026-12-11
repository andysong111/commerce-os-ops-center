import { createHash } from "node:crypto";
import { buildInternalMallPriceTargets, internalPriceGroupTarget } from "./internalChinaPriceGroupPolicy.ts";
import { getMarketsForProductGroup } from "./productGroupMarketRegistry.ts";
import { PRODUCT_LAUNCH_CHANNELS } from "./productLaunchTrackerShopling.ts";
import { marketOnlyLedgerSafety } from "./shoplingMarketAutoResumePolicy.ts";
import { selectReceiptSeoOptionCosts, type ReceiptSeoReportInput, type ReceiptSeoResult } from "./receiptSeoPortfolio.ts";

export function receiptMarketBudget(market: { blocked: boolean; safeBatchCount: number; reasonCodes: string[] },
  product: { blocked: boolean; safeNewProductCount: number }, marketAt: string, productAt: string, cycle: boolean) {
  if (!market.blocked) return { marketLimit: market.safeBatchCount, marketObservedAt: marketAt };
  // The owner permits serial intake registration until account limits are supplied.
  // Bound it by the verified product-code capacity. The dispatch guard deducts
  // outstanding reservations and uses this same snapshot across browser refreshes.
  const missingAccounts = market.reasonCodes.length === 1 && market.reasonCodes[0] === "REQUIRED_MARKET_CAPACITY_MISSING";
  if (cycle && missingAccounts && !product.blocked && product.safeNewProductCount > 0) {
    return { marketLimit: product.safeNewProductCount, marketObservedAt: productAt };
  }
  return { marketLimit: 0, marketObservedAt: marketAt };
}

export function receiptCycleCostHash(costs:Iterable<{barcode:string;draftId:string;receiptId:string;unitCostKrw:number;unitsPerOrder:number}>) {
  const rows=[...costs].sort((a,b)=>a.barcode.localeCompare(b.barcode)).map(c=>[c.barcode,c.draftId,c.receiptId,c.unitCostKrw,c.unitsPerOrder]);
  return createHash("sha256").update(JSON.stringify(["receipt-seo-cost-v1",rows])).digest("hex");
}

export type ReceiptUploadChannel = { profile: string; goodsKey: string; codes: string[] };
export const receiptCycleRunId = (owner: string, draftId: string, card: string) =>
  "seo-run-receipt-cycle-" + createHash("sha256").update(JSON.stringify([owner, draftId, card])).digest("hex");

export function enrolledReceiptBarcodeProofs(members: {runId:string;profile:string;goodsKey:string;barcodes:string[]}[]) {
  const scopes = new Map<string,Map<string,typeof members>>();
  for (const m of members) for (const barcode of new Set(m.barcodes)) {
    const runs = scopes.get(barcode) ?? new Map<string,typeof members>();
    runs.set(m.runId,[...(runs.get(m.runId) ?? []),m]);
    scopes.set(barcode,runs);
  }
  const proofs = new Map<string,string>();
  for (const [barcode,runs] of scopes) {
    if (runs.size !== 1) continue;
    const [run,groups] = [...runs][0];
    if (groups.length !== 6 || new Set(groups.map(g=>g.goodsKey)).size!==6 ||
        !PRODUCT_LAUNCH_CHANNELS.every(c=>groups.filter(g=>g.profile===c.label).length===1)) continue;
    proofs.set(barcode, JSON.stringify([run,groups.map(g=>[g.profile,g.goodsKey]).sort()]));
  }
  return proofs;
}

export function receiptCycleComplete(rows: ReceiptSeoResult[], codes: string[], draftId: string) {
  const expected = new Set(codes);
  const actual = new Set(rows.map(r => r.barcode));
  return !!draftId && expected.size > 0 && expected.size === actual.size && actual.size === rows.length &&
    rows.every(r => expected.has(r.barcode) && r.draftId === draftId && r.state === "DONE" &&
      r.groups?.length === PRODUCT_LAUNCH_CHANNELS.length &&
      PRODUCT_LAUNCH_CHANNELS.every(channel => r.groups!.filter(g => g.profile === channel.label && g.sent && g.enrolled).length === 1));
}

type Row = Record<string, unknown>;
const object = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const array = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const strings = (v: unknown) => array(v).map(String);
const sent = (v: unknown) => v === "sent" || v === "already_registered";

export function receiptSavedMarketPricesMatch(payload: Row, result: Row, policy: Row) {
  if (!payload.receiptDraftId || !payload.receiptRunId || policy.receiptRunId !== payload.receiptRunId || policy.status !== "success" || !policy.requestId) return false;
  const groups = verifiedCycleChannels(payload,result,String(payload.receiptDraftId));
  const prices = array(policy.verifiedMallRows).map(object);
  const barcodes = array(payload.receiptOptionCosts).map(c=>object(c).barcode);
  return groups.length === PRODUCT_LAUNCH_CHANNELS.length && groups.every(group => {
    if (!barcodes.length || group.codes.length !== barcodes.length) return false;
    const channel = array(payload.channels).map(object).find(c=>c.label===group.profile)!;
    const accounts = getMarketsForProductGroup(group.profile);
    const options = array(channel.options).map(object).filter(o=>barcodes.includes(o.barcode));
    return accounts.length>0 && accounts.every(account=>{
      const saved = prices.filter(r=>r.goodsKey===group.goodsKey && r.mallKey===account.mallKey);
      if(saved.length!==1 || !Number.isSafeInteger(saved[0].sale) || Number(saved[0].sale)<=0 ||
        saved[0].consumer!==Number(saved[0].sale)*2) return false;
      return options.every(o=>{
        const target=buildInternalMallPriceTargets({productGroup:group.profile,groupTargetPrice:o.finalSalePriceKrw})
          .find(m=>m.mallKey===account.mallKey);
        return target && target.targetPrice===Number(saved[0].sale)+Number(o.additionalAmountKrw);
      });
    });
  });
}

export function verifiedCycleChannels(payload: Row, result: Row, draftId: string): ReceiptUploadChannel[] {
  if (!draftId || payload.receiptDraftId !== draftId) return [];
  const costs = array(payload.receiptOptionCosts).map(object);
  if (!costs.length || costs.some(c => c.draftId !== draftId || !c.receiptId || !c.barcode ||
    !Number.isSafeInteger(c.unitsPerOrder) || Number(c.unitsPerOrder) <= 0 ||
    !Number.isSafeInteger(c.unitCostKrw) || Number(c.unitCostKrw) <= 0)) return [];
  if (new Set(costs.map(c=>c.barcode)).size !== costs.length) return [];
  const fixed = array(payload.receiptFixedCosts).map(object);
  const groups: ReceiptUploadChannel[] = [];
  for (const {key,label} of PRODUCT_LAUNCH_CHANNELS) {
    const channels = array(payload.channels).map(object).filter(c => c.key === key && c.label === label);
    const receipts = array(result.rows).map(object).filter(r => (r.channel_key ?? r.channelKey ?? r.channel) === key);
    if (channels.length !== 1 || receipts.length !== 1) return [];
    const goodsKey = String(receipts[0].goods_key ?? receipts[0].goodsKey ?? "");
    if (!/^\d{5,9}$/.test(goodsKey)) return [];
    if (!Number.isSafeInteger(channels[0].salePrice) || channels[0].listPrice !== Number(channels[0].salePrice)*2) return [];
    const opts = array(channels[0].options).map(object);
    const codes = costs.filter(c => {
      const overrides = fixed.filter(f => f.barcode === c.barcode);
      if (overrides.length > 1) return false;
      const basis = overrides[0] ?? c;
      if (!Number.isSafeInteger(basis.unitCostKrw) || Number(basis.unitCostKrw)<=0 || basis.unitsPerOrder!==c.unitsPerOrder) return false;
      const target = internalPriceGroupTarget({ latestCostKrw:basis.unitCostKrw, unitsPerOrder:c.unitsPerOrder, productGroup:label });
      return opts.filter(o => o.barcode === c.barcode && o.stockStatus === "ON_SALE" &&
        o.finalSalePriceKrw === target && Number(channels[0].salePrice) > 0 &&
        Number(channels[0].salePrice) + Number(o.additionalAmountKrw) === target).length === 1;
    }).map(c => String(c.barcode));
    groups.push({profile:label, goodsKey, codes});
  }
  return new Set(groups.map(g=>g.goodsKey)).size === 6 ? groups : [];
}

export function buildReceiptCycle(input: ReceiptSeoReportInput, draftId: string) {
  const source = input.lines.filter(l => l.draftId === draftId && Number.isSafeInteger(l.quantity) && l.quantity > 0);
  const covered = new Set<string>();
  function matchingCards(line: typeof source[number]) {
    const cards = input.cards.filter(c=>c.codes.includes(line.barcode));
    if (!line.model || !/^AAA\d+$/i.test(line.model)) return cards;
    return cards.filter(c=>c.model===line.model);
  }
  const rows: ReceiptSeoResult[] = source.map(l => {
    const cards = matchingCards(l);
    for (const card of cards) covered.add(card.id);
    const card = cards.length === 1 ? cards[0] : undefined;
    return { barcode:l.barcode, quantity:l.quantity, itemId:card?.id ?? "", model:card?.model ?? "", draftId,
      runId:card ? receiptCycleRunId(input.owner,draftId,card.id) : "", state:"HOLD", markets:0,
      rotation:"이번 입고 새 회차 · 물갈이 편입 대기", reason:card ? "" : cards.length ? "여러 출시 카드의 B코드가 겹칩니다." : "연결할 출시 카드가 없습니다." };
  });
  let marketSlots = input.marketSlots, productSlots = input.productSlots;
  const approvedIds = new Set(input.cards.filter(card => card.approvedForReceipt).map(card => card.id));
  for (const id of [...covered].sort((a,b) => Number(approvedIds.has(b)) - Number(approvedIds.has(a)) || a.localeCompare(b))) {
    const items = rows.filter(r => r.itemId === id);
    if (!items.length) continue;
    const card = input.cards.find(c => c.id === id)!;
    const runId = items[0].runId;
    const lines = source.filter(l => items.some(i=>i.barcode===l.barcode));
    const job = input.jobs.find(j => j.launch_item_id === id && j.run_id === runId);
    const set = (state: ReceiptSeoResult["state"], reason: string) => items.forEach(r => Object.assign(r,{state,reason}));
    const ambiguous = lines.some(line=>matchingCards(line).length !== 1);
    if (ambiguous || input.isolatedIds.has(id) || card.excluded) {
      if (!ambiguous && !input.isolatedIds.has(id) && card.warehouseReview && !job) {
        for (const row of items) row.warehouseReview = card.warehouseReview;
      }
      set("HOLD",card.excluded || (ambiguous ? "출시 카드의 입고 옵션 연결 확인 필요" : "격리된 출시 카드 확인 필요")); continue;
    }
    if (job && (job.archived_at || object(job.input_payload).receiptDraftId !== draftId)) {
      set("HOLD","기존 작업의 차시·보관 상태 확인 필요"); continue;
    }
    if (job?.registration_status === "success") {
      const proof = input.verifiedUploads.get(String(job.registration_job_id));
      const groups = proof?.channels ?? [];
      const keys = strings(object(job.registration_payload).goodsKeys);
      if (proof?.itemId !== id || groups.length !== 6 || keys.length !== 6 || new Set(keys).size!==6 ||
          !groups.every(g=>keys.includes(g.goodsKey) && proof.goodsKeys.includes(g.goodsKey))) {
        set("HOLD","이번 회차 업로드·여섯 그룹 상품코드 원본 확인 필요"); continue;
      }
      const ledger = input.ledger.filter(l=>keys.includes(String(l.goods_key)));
      const ownerConflict = [...ledger,...input.registry.filter(l=>keys.includes(String(l.goods_key)))].some(l=>l.launch_item_id!==id);
      if (ownerConflict || ledger.some(l => !groups.some(g => g.goodsKey === l.goods_key && g.profile === l.profile) ||
          sent(l.status) !== sent(l.market_status)) || new Set(ledger.map(l=>l.goods_key)).size !== ledger.length) {
        set("HOLD","상품코드·마켓 그룹의 연동 원장이 일치하지 않습니다."); continue;
      }
      const registry = input.registry.filter(l => keys.includes(String(l.goods_key)));
      if (groups.some(g => {
        const channel = PRODUCT_LAUNCH_CHANNELS.find(c => c.label === g.profile);
        return !channel || registry.filter(l => l.goods_key === g.goodsKey && l.launch_item_id === id &&
          l.product_group_key === channel.key && l.product_group_label === channel.label && l.shopling_status === "success").length !== 1;
      })) {
        set("HOLD","이번 회차의 샵플링 그룹 원본 등록 기록 확인 필요");
        continue;
      }
      if (groups.some(g => items.some(r=>!g.codes.includes(r.barcode)))) {
        set("HOLD","새 업로드에 없는 입고 옵션 확인 필요");
        continue;
      }
      for (const row of items) {
        row.groups = groups.map(g => {
          const l=ledger.find(l=>l.goods_key===g.goodsKey);
          const registered = g.codes.includes(row.barcode) && sent(l?.status) && sent(l?.market_status);
          return {profile:g.profile,goodsKey:g.goodsKey,sent:registered,enrolled:registered &&
            !!input.enrolled?.get(runId)?.includes(g.goodsKey)};
        });
        row.markets=row.groups.filter(g=>g.sent).length;
        row.rotation="이번 회차 물갈이 편입 "+row.groups.filter(g=>g.enrolled).length+"/6";
      }
      if (items.every(r=>r.groups?.every(g=>g.enrolled))) {set("DONE","새 마켓 상품번호와 물갈이 기록 연결 완료");continue;}
      if (items.every(r=>r.markets===6)) {set("HOLD","새 마켓 상품번호·물갈이 연결 확인 중");continue;}
      if (!marketOnlyLedgerSafety(keys,ledger).safe) {set("HOLD","기존 마켓 접수 결과·실패 사유 확인 필요");continue;}
      if (marketSlots > 0) {marketSlots--;set("RESUME","이번 회차의 미송신 그룹 이어가기");}
      else set("HOLD","마켓 등록 가능 수량 확인 대기");
      continue;
    }
    const newer = input.lines.some(l=>card.codes.includes(l.barcode) && l.draftId !== draftId &&
      l.receivedAt > Math.max(...lines.map(x=>x.receivedAt)));
    if (newer) {set("HOLD","최근 재입고 원가와 이 차시의 등록 가격 대조 필요");continue;}
    const failedPreparation = job?.status === "failed" && job.registration_status === "idle" &&
      !job.registration_job_id && object(job.input_payload).autoQueueShoplingRegistration === false &&
      typeof job.updated_at === "string" && !!job.updated_at;
    if (job && !failedPreparation && (job.status === "failed" || job.status === "cancelled" || job.registration_status === "failed")) {
      set("HOLD","이번 회차의 실패 기록 확인 필요");continue;
    }
    if (job && !failedPreparation && !(job.status === "ready" && job.registration_status === "idle")) {set("ACTIVE","이번 회차의 기존 작업 처리 중");continue;}
    if (card.materialError) {set("HOLD",card.materialError);continue;}
    try {
      const basis=selectReceiptSeoOptionCosts(lines.map(l=>l.barcode),card.goodsKeys,lines,draftId,card.explicitUnits);
      const hash=receiptCycleCostHash(basis.values());
      if(job && object(job.input_payload).receiptCostHash!==hash)throw Error("회차 승인 후 원가·판매단위 변경 확인 필요");
      items.forEach(r=>r.costHash=hash);
    }
    catch (e) {set("HOLD",e instanceof Error ? e.message : "입고 원가·판매단위 확인 필요");continue;}
    const otherOpen = input.jobs.some(j=>j.launch_item_id===id && j.run_id!==runId && !j.archived_at &&
      (["queued","running"].includes(String(j.status)) || ["queued","running","submitting"].includes(String(j.registration_status))));
    if (otherOpen) {set("HOLD","이 상품의 기존 등록 작업 결과 대기");continue;}
    if (failedPreparation && job) {
      for (const row of items) row.checkpointRetry = {revision:String(job.updated_at),name:card.name};
      set("HOLD","SEO 자료 준비 중단 · 저장된 체크포인트에서 재실행 가능");continue;
    }
    if (marketSlots <= 0 || productSlots <= 0) {
      for (const row of items) row.preparation = job ? "prepared" : "can_prepare";
      set("HOLD", job ? "SEO 자료 준비 완료 · 마켓 등록 자리 대기" : "입고 원가·등록 자료 확인 완료 · 마켓 등록 자리 대기");
      continue;
    }
    marketSlots--;productSlots--;set(job ? "READY" : "NEW",job ? "이번 입고 SEO 준비 완료" : "이번 입고 새 SEO 회차 등록 가능");
  }
  return {rows:rows.sort((a,b)=>a.barcode.localeCompare(b.barcode)),coveredItemIds:[...covered]};
}
