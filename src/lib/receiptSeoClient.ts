import type { ReceiptSeoResult } from "./receiptSeoPortfolio";
import {
  createHandoffToken,
  handoffToExtension,
  probeExtension,
} from "./seoMarketBrowserBridge";

const marketApi = "/api/shopling-market-auto-orchestration";
type Mode = "full_pipeline" | "market_only";
type ReceiptIntent = {
  runIds: string[];
  batchId: string;
  handoff?: {
    ids: string[];
    mode: Mode;
    token: string;
    delivered?: boolean;
    submitted?: boolean;
  };
};
function key(draftId: string) {
  return "commerceOs.receiptSeo.cycle.v2." + draftId;
}
function save(draftId: string, intent: ReceiptIntent) {
  window.localStorage.setItem(key(draftId), JSON.stringify(intent));
}
export function hasReceiptSeoIntent(draftId: string) {
  return !!window.localStorage.getItem(key(draftId));
}

class ReceiptRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function json(url: string, body?: Record<string, unknown>) {
  const res = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await res.json();
  if (!res.ok || data.ok !== true)
    throw new ReceiptRequestError(
      data.message || "입고 SEO 요청을 확인하세요.",
      res.status,
    );
  return data;
}
export async function fetchReceiptSeo(
  draftId: string,
): Promise<ReceiptSeoResult[]> {
  const data = await json(
    "/api/china-order-manager/receipt-seo?draftId=" +
      encodeURIComponent(draftId),
  );
  if (!Array.isArray(data.rows))
    throw new Error("입고 SEO 조회 결과를 확인하세요.");
  return data.rows;
}
export async function prepareReceiptSeo(draftId:string, rows:ReceiptSeoResult[]) {
  const batch = [...new Map(rows.filter(r=>r.draftId===draftId && r.preparation==="can_prepare" && r.costHash)
    .map(r=>[r.runId,r])).values()].slice(0,250);
  if (!batch.length) throw Error("SEO 자료를 준비할 상품이 없습니다.");
  const result = await json("/api/seo-run-jobs",{action:"enqueue",receiptDraftId:draftId,
    receiptPreparation:Object.fromEntries(batch.map(r=>[r.runId,r.costHash])),
    runs:batch.map(r=>({id:r.itemId,runId:r.runId,autoQueueShoplingRegistration:false})),
    batchId:"seo-bulk-receipt-"+crypto.randomUUID()});
  const accepted = new Set((result.jobs ?? []).map((j:{run_id:string})=>j.run_id));
  const count = batch.filter(r=>accepted.has(r.runId)).length;
  const skipped = [...(result.missing ?? []),...(result.excluded ?? [])].join(" · ");
  return "SEO 자료 준비 접수 "+count+"/"+batch.length+"상품"+(skipped ? " · "+skipped : "");
}
export async function retryReceiptPreparation(draftId:string,row:ReceiptSeoResult) {
  if (row.draftId!==draftId || !row.checkpointRetry) throw Error("재실행 대상이 바뀌었습니다.");
  const data=await json("/api/seo-run-jobs",{action:"retry",receiptDraftId:draftId,runIds:[row.runId],revision:row.checkpointRetry.revision});
  if (!data.jobs?.some((j:{run_id:string})=>j.run_id===row.runId)) throw Error("재실행 접수 기록을 확인하세요.");
  return row.model+" SEO 자료 준비 재접수 완료";
}
export function receiptCheckpointRows(draftId: string, rows: ReceiptSeoResult[]) {
  return [...new Map(rows.filter(row => row.draftId === draftId && row.checkpointRetry)
    .map(row => [row.runId, row])).values()];
}

export async function retryReceiptCheckpoints(draftId: string, rows: ReceiptSeoResult[]) {
  const targets = receiptCheckpointRows(draftId, rows);
  let accepted = 0;
  const uncertain: string[] = [];
  for (let offset = 0; offset < targets.length; offset += 20) {
    const batch = targets.slice(offset, offset + 20);
    try {
      const data = await json("/api/seo-run-jobs", {
        action: "retry_receipt_checkpoints", receiptDraftId: draftId,
        runIds: batch.map(row => row.runId),
        revisions: Object.fromEntries(batch.map(row => [row.runId, row.checkpointRetry!.revision])),
      });
      const received = new Set(data.jobs.map((job: {run_id: string}) => job.run_id));
      const unknown = batch.filter(row => data.uncertain.includes(row.runId));
      accepted += batch.filter(row => received.has(row.runId)).length;
      uncertain.push(...unknown.map(row => row.model));
    } catch {
      uncertain.push(...batch.map(row => row.model));
    }
  }
  const changed = targets.length - accepted - uncertain.length;
  return `체크포인트 재실행 접수 ${accepted}/${targets.length}상품` +
    (changed ? ` · 상태 변경으로 건너뜀 ${changed}상품` : "") +
    (uncertain.length ? ` · 접수 확인 필요 ${uncertain.join(", ")}` : "");
}

export async function confirmReceiptWarehouse(draftId:string,itemId:string,revision:string) {
  await json("/api/china-order-manager/receipt-seo",{action:"confirmWarehouseOptions",draftId,itemId,revision});
}
export async function enrollReceiptSeo(draftId:string) {
  let after="", waiting=0;
  for (;;) {
    const page=await json("/api/china-order-manager/receipt-seo",{draftId,action:"enroll",after});
    waiting+=page.waiting;
    if(!page.remaining) return waiting;
    if(!page.after || page.after<=after) throw Error("물갈이 연결 진행 기록 확인 필요");
    after=page.after;
  }
}
export async function advanceReceiptSeo(
  draftId: string,
  rows: ReceiptSeoResult[],
  start: boolean,
  onTerminal?: (runIds: string[]) => void,
) {
  const advance = async () => {
    const stored = window.localStorage.getItem(key(draftId));
    let intent: ReceiptIntent;
    if (!stored) {
      if (!start) return "";
      const runIds = [
        ...new Set(
          rows
            .filter((r) => ["NEW", "READY", "RESUME"].includes(r.state))
            .map((r) => r.runId),
        ),
      ];
      if (!runIds.length) return "현재 등록 가능한 입고 상품이 없습니다.";
      intent = { runIds, batchId: "seo-bulk-receipt-" + crypto.randomUUID() };
      save(draftId, intent);
    } else {
      intent = JSON.parse(stored) as ReceiptIntent;
      if (
        !Array.isArray(intent.runIds) ||
        !intent.runIds.length ||
        !intent.batchId
      )
        throw new Error("저장된 입고 SEO 실행 기록을 확인하세요.");
    }
    const handoff = intent.handoff;
    if (handoff) {
      const payload = {
        receiptDraftId: draftId,
        runIds: handoff.ids,
        handoffToken: handoff.token,
        mode: handoff.mode,
      };
      const { handoff: original } = await json(marketApi, {
        ...payload,
        action: "receipt_handoff_status",
      });
      if (original?.terminal) {
        const affected=rows.filter(r=>handoff.ids.includes(r.runId));
        const awaitingLedger = !affected.length || affected.some(r=>["NEW","READY","ACTIVE"].includes(r.state));
        onTerminal?.(handoff.ids);
        // A terminal exception has an original submission. Preserve it for reconciliation;
        // only other selected cards may be dispatched automatically.
        const rest=intent.runIds.filter(id=>!handoff.ids.includes(id));
        if(original.state!=="completed"){
          if(rest.length)save(draftId,{runIds:rest,batchId:intent.batchId});
          else window.localStorage.removeItem(key(draftId));
          return original.error || "원래 마켓 접수의 실패 사유 확인 필요 · 나머지 상품을 이어갑니다.";
        }
        if (rest.length)
          save(draftId, { runIds: rest, batchId: intent.batchId });
        else window.localStorage.removeItem(key(draftId));
        if (awaitingLedger) return "원래 마켓 접수가 끝났습니다. 원장 반영 확인 대기 · 남은 상품을 이어갑니다.";
        return rest.length
          ? "마켓전송 완료 · 나머지 입고 상품 확인 중"
          : "선택한 입고 상품의 마켓전송 완료";
      }
      if (original?.activeAgent)
        return "확장프로그램에서 원래 마켓전송 작업을 처리하고 있습니다.";
      if (handoff.delivered) return "원래 마켓전송 결과 확인 중";
      if (!(await probeExtension()))
        return "Shopling 전송 확장 연결 대기 · 연결 후 기존 작업을 이어갑니다.";
      if (!original && handoff.submitted)
        return "원래 등록 요청의 접수 결과를 확인 중입니다.";
      if (!original) {
        handoff.submitted = true;
        save(draftId, intent);
      }
      let result = original;
      if (!result) {
        try {
          result = await json(marketApi, {
            ...payload,
            action:
              handoff.mode === "market_only" ? "create_market_only" : "create",
          });
        } catch (error) {
          if (error instanceof ReceiptRequestError && error.status === 409) {
            const recovered = await json(marketApi, {
              ...payload,
              action: "receipt_handoff_status",
            });
            if (!recovered.handoff) {
              const rest = intent.runIds.filter(
                (id) => !handoff.ids.includes(id),
              );
              if (rest.length)
                save(draftId, { batchId: intent.batchId, runIds: rest });
              else window.localStorage.removeItem(key(draftId));
            }
          }
          throw error;
        }
      }
      if (
        !result.orchestrationId ||
        (!original && result.handoffToken !== handoff.token)
      )
        throw new Error("원래 마켓전송 작업을 확인하세요.");
      if (await handoffToExtension(result.orchestrationId, handoff.token)) {
        handoff.delivered = true;
        save(draftId, intent);
        return "입고 상품을 기존 마켓전송 대기열에 전달했습니다.";
      }
      throw new Error(
        "확장프로그램 인계 확인 대기 · 원래 작업으로 이어갑니다.",
      );
    }
    const selected = [
      ...new Map(
        rows
          .filter((r) => r.runId && intent.runIds.includes(r.runId))
          .map((r) => [r.runId, r]),
      ).values(),
    ];
    const fresh = selected.filter((r) => r.state === "NEW");
    if (fresh.length) {
      const runs = fresh.map((r) => ({
        id: r.itemId,
        runId: r.runId,
        batchId: intent.batchId,
        autoQueueShoplingRegistration: false,
      }));
      let data;
      try {
        data = await json("/api/seo-run-jobs", {
          action: "enqueue",
          receiptDraftId: draftId,
          batchId: intent.batchId,
          runs,
        });
      } catch (error) {
        if (
          error instanceof ReceiptRequestError &&
          [409, 422].includes(error.status)
        ) {
          const remaining = intent.runIds.filter(
            (id) => !fresh.some((r) => r.runId === id),
          );
          if (remaining.length)
            save(draftId, { runIds: remaining, batchId: intent.batchId });
          else window.localStorage.removeItem(key(draftId));
        }
        throw error;
      }
      const accepted = new Set(
        (data.jobs ?? []).map((j: { run_id: string }) => j.run_id),
      );
      const missed = fresh.filter((r) => !accepted.has(r.runId));
      if (missed.length) {
        const remaining = intent.runIds.filter(
          (id) => !missed.some((r) => r.runId === id),
        );
        if (remaining.length)
          save(draftId, { runIds: remaining, batchId: intent.batchId });
        else window.localStorage.removeItem(key(draftId));
        return (
          [...(data.excluded ?? []), ...(data.missing ?? [])].join(" · ") ||
          "일부 입고 상품의 SEO 자료를 확인하세요."
        );
      }
      return "SEO 대량등록 대기열에서 상품 자료를 준비하고 있습니다.";
    }
    const resume = selected.filter((r) => r.state === "RESUME"),
      ready = selected.filter((r) => r.state === "READY");
    const batch = resume.length ? resume : ready;
    if (batch.length) {
      intent.handoff = {
        ids: [batch[0].runId],
        mode: resume.length ? "market_only" : "full_pipeline",
        token: createHandoffToken(),
      };
      save(draftId, intent);
      return advance();
    }
    if (selected.some((r) => r.state === "ACTIVE"))
      return "기존 SEO 작업 처리 중";
    window.localStorage.removeItem(key(draftId));
    return selected.length === intent.runIds.length &&
      selected.every((r) => r.state === "DONE")
      ? "선택한 입고 상품의 마켓 등록 확인 완료"
      : "입고 또는 등록 상태가 바뀌었습니다. B코드별 결과를 확인하세요.";
  };
  if (!navigator.locks) return advance();
  return navigator.locks.request(key(draftId), { ifAvailable: true }, (lock) =>
    lock
      ? advance()
      : Promise.resolve("다른 창에서 같은 입고 차시를 처리하고 있습니다."),
  );
}
