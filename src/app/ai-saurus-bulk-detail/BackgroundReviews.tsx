"use client";

import { useEffect, useRef, useState } from "react";
import type { AiSaurusDetailBatch, AiSaurusBatchProduct } from "@/lib/aiSaurusBulkDetailTypes";
import { backgroundRequest, reviewDraft, type BackgroundStatus, type ReviewDraft } from "@/lib/aiSaurusBulkDetailBackground";

import AiSaurusCardStatus from "./AiSaurusCardStatus";
import OpsQualityPanel from "./OpsQualityPanel";
import AiSaurusCardLinks from "./AiSaurusCardLinks";

type Props = {
  onStates: (next: Record<string, BackgroundStatus>) => void;
  batch: AiSaurusDetailBatch; busy: boolean; maxCredits: number | null;
  request: (payload: Record<string, unknown>) => Promise<{batch: AiSaurusDetailBatch; launchUrl?: string}>;
  onSaved: (batch: AiSaurusDetailBatch) => void;
};
const control = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const field = "w-full min-w-0 rounded-md border border-slate-300 px-2 py-1.5 text-sm";
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function BackgroundProductCard({batchId, product, status}: {batchId:string; product:AiSaurusBatchProduct; status:BackgroundStatus}) {
  const dispatch = product.dispatch!;
  const attempt = dispatch.attempt;
  const storageKey = "ops-saurus-review:" + attempt;
  const groups = status.groups ?? [];
  const current = reviewDraft(groups, status.single ?? "");
  const identity = JSON.stringify([status.isSingle, groups.map(g => [g.id, g.values.map(v => v.id)])]);
  const [edited, setEdited] = useState<{identity:string; draft:ReviewDraft} | null>(() => {
    try { return JSON.parse(sessionStorage.getItem(storageKey) || "null"); }
    catch { return null; }
  });
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const draft = edited?.identity === identity ? edited.draft : current;
  function change(update: (next:ReviewDraft) => void) {
    const next = structuredClone(draft);
    update(next);
    const entry = {identity, draft:next};
    setEdited(entry);
    try { sessionStorage.setItem(storageKey, JSON.stringify(entry)); } catch { /* Editing still works in this tab. */ }
  }
  const complete = status.isSingle ? Boolean(draft.single.trim()) : groups.length > 0 && groups.every((g,i) => {
    const entry = draft.groups[i];
    const selected = entry.values.filter(v => v.selected);
    return selected.length ? Boolean(entry.displayName.trim()) && selected.every(v => v.displayName.trim()) : g.optional === true;
  }) && draft.groups.some(g => g.values.some(v => v.selected));
  async function start() {
    if (lock.current || sent || !complete) return;
    lock.current = true;
    setSending(true);
    setError("");
    try {
      const fields = {draft, credits:dispatch.maxCredits};
      await backgroundRequest(batchId, "apply", attempt, fields);
      for (let i = 0; i < 12; i++) {
        const reply = await backgroundRequest(batchId, "read", attempt);
        if (reply.phase === "review" && reply.ready &&
            JSON.stringify(reviewDraft(reply.groups ?? [], reply.single ?? "")) === JSON.stringify(draft)) {
          const confirmed = await backgroundRequest(batchId, "confirm", attempt, fields);
          if (confirmed.phase !== "started") throw Error("제작 접수를 확인하지 못했습니다.");
          setSent(true);
          return;
        }
        await wait(250);
      }
      throw Error("판매할 필수 옵션과 판매명을 모두 확인해 주세요.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "제작을 시작하지 못했습니다."); }
    finally { lock.current = false; setSending(false); }
  }
  const review = status.phase === "review" && !sent && !product.dispatch?.providerJobId;
  return <article className="rounded-xl border border-blue-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">{[product.model,product.name,product.bCodes?.join(" · ")].filter(Boolean).join(" · ")}</h3>
      <span className="text-xs font-semibold text-blue-800"><AiSaurusCardStatus item={product}
        phase={sent ? "started" : status.phase} sending={sending} fallback="수집 중" /></span>
    </div>
    <AiSaurusCardLinks batchId={batchId} item={product} />
    {product.dispatch?.attention && <OpsQualityPanel key={product.dispatch.attention} batchId={batchId} item={product} />}
    {review ? <fieldset className="mt-3 space-y-3" disabled={sending}>
      {status.isSingle && <label className="block text-sm font-semibold">단품 판매명<input className={field} value={draft.single} maxLength={100}
        onChange={e => change(d => {d.single = e.target.value;})} /></label>}
      {groups.map((group,i) => <div key={group.id} className="space-y-2 rounded-lg border border-slate-200 p-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-48 flex-1 text-sm font-semibold">옵션 그룹명 · {group.sourceName}
            <input className={field} maxLength={120} value={draft.groups[i].displayName}
              onChange={e => change(d => {d.groups[i].displayName = e.target.value;})} /></label>
          {group.color && <label className="flex items-center gap-1.5 py-2 text-sm"><input type="checkbox" checked={draft.groups[i].random}
            onChange={e => change(d => {d.groups[i].random = e.target.checked;})} />색상 랜덤 발송</label>}
        </div>
        <div className="flex items-center gap-3 text-xs"><span>{group.optional ? "선택 사항" : "필수"} · {draft.groups[i].values.filter(v => v.selected).length}개 선택</span>
          {[true,false].map(all => <button type="button" key={String(all)} className="text-blue-800 underline" onClick={() => change(d => {
            d.groups[i].values.forEach(v => {v.selected = all;});
          })}>{all ? "전체 선택" : "전체 해제"}</button>)}
        </div>
        {group.values.map((v,j) => <div key={v.id} className="grid grid-cols-[auto_1fr] items-center gap-2 border-t border-slate-100 pt-2 sm:grid-cols-[auto_minmax(9rem,1fr)_minmax(12rem,2fr)]">
          <input type="checkbox" aria-label={v.sourceName + " 판매 선택"} checked={draft.groups[i].values[j].selected}
            onChange={e => change(d => {d.groups[i].values[j].selected = e.target.checked;})} />
          <span className="flex items-center gap-2 break-words text-sm">{v.imageUrl && <img src={v.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-10 w-10 rounded object-cover" />}{v.sourceName}</span>
          <input className={field + " col-span-2 sm:col-span-1"} aria-label={v.sourceName + " 판매 옵션명"} maxLength={120} value={draft.groups[i].values[j].displayName}
            onChange={e => change(d => {d.groups[i].values[j].displayName = e.target.value;})} />
        </div>)}
      </div>)}
      <button className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50" type="button" disabled={!complete || sending} onClick={() => void start()}>
        {sending ? "제작 요청 확인 중…" : "검토 완료 · 제작 시작 (" + dispatch.maxCredits + "크레딧)"}</button>
    </fieldset> : status.message && <p className="mt-2 text-sm text-slate-600">{status.message}</p>}
    {(status.phase === "attention" || status.phase === "failed") && <button type="button" className={control}
      onClick={() => void backgroundRequest(batchId, "focus", attempt).catch(e => setError(e.message))}>해당 상품의 수집 창 확인</button>}
    {error && <p role="alert" className="mt-2 text-sm text-rose-800">{error}</p>}
  </article>;
}

export default function BackgroundReviewMonitor(props:Props) {
  const latest = useRef(props);
  useEffect(() => { latest.current = props; }, [props]);
  const [error,setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer:ReturnType<typeof setTimeout>;
    const tracked = new Map<string,number>();
    async function tick() {
      let delay = 2000;
      try {
        const {batch,busy,maxCredits,request,onSaved} = latest.current;
        const rows = batch.products.filter(p => p.stage === "running" && p.dispatch);
        if (busy || (!rows.length && !batch.queuedIds?.length && !tracked.size)) return;
        const rpc = (action:string, attempt:string, fields:Record<string,unknown> = {}) => backgroundRequest(batch.id,action,attempt,fields);
        const call = (action:string, id:string, extra:Record<string,unknown>={}) =>
          request({action,batchId:batch.id,revision:batch.revision,itemIds:[id],maxCredits,...extra});
        for (const attempt of tracked.keys()) {
          if (rows.some(row => row.dispatch!.attempt === attempt)) continue;
          await rpc("close",attempt);
          tracked.delete(attempt);
        }
        if (!rows.length && !batch.queuedIds?.length) return;
        if (rows.some(row => !row.dispatch?.providerJobId) || batch.queuedIds?.length) await rpc("ping","");
        let advance = true;
        const snapshots:Record<string,BackgroundStatus> = {};
        for (const row of rows) {
          const dispatch = row.dispatch!;
          const attempt = dispatch.attempt;
          if (!tracked.has(attempt)) tracked.set(attempt,0);
          const result:BackgroundStatus = dispatch.providerJobId ? {ok:true,phase:"started"} : await rpc("read",attempt);
          if (!active) return;
          if (result.phase === "missing") {
            const resumed = await call("resume",row.id);
            if (!active) return;
            onSaved(resumed.batch);
            if (resumed.launchUrl) await rpc("open",attempt,{launch:resumed.launchUrl});
            return;
          }
          snapshots[attempt] = result;
          if (!["review","started","failed"].includes(result.phase)) advance = false;
        }
        if (!active) return;
        latest.current.onStates(snapshots);
        setError("");
        const next = batch.queuedIds?.[0];
        if (next && advance) {
          const opened = await call("start",next,{backgroundReview:true});
          if (!active) return;
          onSaved(opened.batch);
          const attempt = opened.batch.products.find(p => p.id === next)?.dispatch?.attempt;
          if (attempt && opened.launchUrl) await rpc("open",attempt,{launch:opened.launchUrl});
          return;
        }
        const due = rows.filter(row => {
          const attempt = row.dispatch!.attempt;
          return Date.now() - (tracked.get(attempt) || 0) > (snapshots[attempt].phase === "started" ? 8000 : 45000);
        }).sort((a,b) => (tracked.get(a.dispatch!.attempt)||0) - (tracked.get(b.dispatch!.attempt)||0))[0];
        if (due) {
          const saved = await call("refresh",due.id);
          if (active) { tracked.set(due.dispatch!.attempt,Date.now()); onSaved(saved.batch); }
        }
      } catch (cause) {
        // Provider-side jobs can finish or need review even while the browser importer is offline.
        const {batch,request,onSaved} = latest.current;
        const due = batch.products.filter(row => row.stage === "running" && row.dispatch?.providerJobId)
          .sort((a,b) => (tracked.get(a.dispatch!.attempt) || 0) - (tracked.get(b.dispatch!.attempt) || 0))[0];
        if (active && due?.dispatch && Date.now() - (tracked.get(due.dispatch.attempt) || 0) > 8000) {
          tracked.set(due.dispatch.attempt,Date.now());
          try {
            const reply = await request({action:"refresh",batchId:batch.id,revision:batch.revision,itemIds:[due.id]});
            if (active) onSaved(reply.batch);
          } catch { /* Retry on the next poll. */ }
        }
        if (active) setError(cause instanceof Error ? cause.message : "수집 연결을 확인해 주세요.");
        delay = 8000;
      } finally { if (active) timer = setTimeout(() => void tick(),delay); }
    }
    void tick();
    return () => { active = false; clearTimeout(timer); };
  }, [props.batch.id]);
  return error ? <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm">{error} {error.includes("Importer") &&
    <a className="underline" target="_blank" rel="noreferrer" href="https://ai-saurus.com/extension/install">확장프로그램 업데이트</a>}</p> : null;
}
