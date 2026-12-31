"use client";

import { useEffect, useRef, useState } from "react";
import type { AiSaurusDetailBatch, AiSaurusBatchProduct } from "@/lib/aiSaurusBulkDetailTypes";
import {cardDecision,saurusIssue} from "@/lib/aiSaurusBulkDetailDiagnostics";
import SaurusProblem from "./SaurusProblem";
import { backgroundRequest, confirmPending, reserveConfirm, reviewDraft, type BackgroundStatus, type ReviewDraft, type ReviewGroup } from "@/lib/aiSaurusBulkDetailBackground";

import AiSaurusCardStatus from "./AiSaurusCardStatus";
import OpsQualityPanel from "./OpsQualityPanel";
import AiSaurusCardLinks from "./AiSaurusCardLinks";

type Props = {
  verifyBridge:()=>Promise<void>;
  onStates: (next: Record<string, BackgroundStatus>) => void;
  batch: AiSaurusDetailBatch; busy: boolean; maxCredits: number | null;
  request: (payload: Record<string, unknown>) => Promise<{batch: AiSaurusDetailBatch; launchUrl?: string}>;
  onSaved: (batch: AiSaurusDetailBatch) => void;
};
const control = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const field = "w-full min-w-0 rounded-md border border-slate-300 px-2 py-1.5 text-sm";
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function optionIdentity(single:boolean | undefined, groups:ReviewGroup[]) {
  return JSON.stringify([single, groups.map(g => [g.id,g.sourceName,g.values.map(v => [v.id,v.sourceName])])]);
}

function validDraft(saved:ReviewDraft, current:ReviewDraft) {
  return typeof saved?.single === "string" && Array.isArray(saved.groups) && saved.groups.length === current.groups.length &&
    saved.groups.every((g,i)=>g?.id === current.groups[i].id && typeof g.displayName === "string" &&
      Array.isArray(g.values) && g.values.length === current.groups[i].values.length &&
      g.values.every((v,j)=>v?.id === current.groups[i].values[j].id && typeof v.displayName === "string" && typeof v.selected === "boolean"));
}

export function BackgroundProductCard({batchId, product, status, busy, recover, verifyBridge}: {
  verifyBridge:Props["verifyBridge"];
  batchId:string; product:AiSaurusBatchProduct; status:BackgroundStatus; busy:boolean;
  recover:(resume:boolean)=>Promise<void>;
}) {
  const dispatch = product.dispatch!;
  const attempt = dispatch.attempt;
  const storageKey = "ops-saurus-review:" + attempt;
  const groups = status.phase === "review" ? status.groups ?? [] : [];
  const current = reviewDraft(groups, status.single ?? "");
  const identity = optionIdentity(status.isSingle,groups);
  const [edited, setEdited] = useState<{identity:string; draft:ReviewDraft} | null>(() => {
    try { return JSON.parse(sessionStorage.getItem(storageKey) || "null"); }
    catch { return null; }
  });
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const [sent, setSent] = useState(() => confirmPending(attempt));
  const job = Boolean(dispatch.providerJobId);
  const mode = cardDecision({job,pending:sent,phase:status.phase,issue:status.message,sameVersion:true}).mode;
  const [error, setError] = useState("");
  const draft = edited?.identity === identity && validDraft(edited.draft,current) ? edited.draft : current;
  // A supplier can use the same retail colour for different pack sizes.
  // Multiple option groups cannot be safely compared to flat sourcing rows.
  const hints = groups.length === 1 && !status.isSingle ? product.reviewOptions ?? [] : [];
  const savedNames = new Set(hints.map(hint => hint.sourceName));
  const chosen = hints.length ? groups[0].values.filter((_,i) => draft.groups[0].values[i].selected) : [];
  const different = chosen.length > 0 && (chosen.length !== savedNames.size ||
    new Set(chosen.map(value=>value.sourceName)).size !== chosen.length ||
    chosen.some(value => !savedNames.has(value.sourceName)));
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
    if (lock.current || busy || mode !== "review" || confirmPending(attempt) || !complete) return;
    lock.current = true;
    setSending(true);
    setError("");
    try {
      // The user may have switched Importers since the last automatic poll.
      try { await verifyBridge(); } catch { return; }
      const fields = {draft, credits:dispatch.maxCredits};
      const applied = await backgroundRequest(batchId, "apply", attempt, fields);
      if (applied.phase !== "review") throw Error("OPS-REVIEW");
      for (let i = 0; i < 12; i++) {
        const reply = await backgroundRequest(batchId, "read", attempt);
        if (reply.phase === "attention" || reply.phase === "failed") throw Error(reply.message || "OPS-REVIEW");
        if (reply.phase === "review" && optionIdentity(reply.isSingle,reply.groups ?? []) !== identity) throw Error("OPS-CHANGED");
        if (reply.phase === "review" && reply.ready === true &&
            JSON.stringify(reviewDraft(reply.groups ?? [], reply.single ?? "")) === JSON.stringify(draft)) {
          reserveConfirm(attempt);
          setSent(true);
          const confirmed = await backgroundRequest(batchId, "confirm", attempt, fields);
          if (confirmed.phase !== "started") throw Error("제작 접수를 확인하지 못했습니다.");
          return;
        }
        await wait(250);
      }
      throw Error("OPS-REVIEW");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "제작을 시작하지 못했습니다."); }
    finally { lock.current = false; setSending(false); }
  }
  const review = mode === "review" && !status.refreshIssue;
  const slow = status.slow;
  const issue = !job && (status.phase === "failed" || status.phase === "attention") ? status.message || "OPS-UNKNOWN"
    : mode === "resume" ? "OPS-MISSING" : slow && !job && !sent ? "OPS-SLOW" : "";
  async function recoverItem(resume:boolean) {
    if (busy || lock.current) return;
    lock.current = true;
    setError("");
    setSending(true);
    try { await recover(resume); }
    catch (cause) { setError(saurusIssue(cause).code); }
    finally { lock.current = false; setSending(false); }
  }
  return <article data-product-id={product.id} data-saurus-phase={status.phase} className="rounded-xl border border-blue-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">{[product.model,product.name,product.bCodes?.join(" · ")].filter(Boolean).join(" · ")}</h3>
      <span className="text-xs font-semibold text-blue-800"><AiSaurusCardStatus item={product}
        phase={mode === "pending" ? "started" : status.phase} sending={sending && review} fallback="수집 중" /></span>
    </div>
    <AiSaurusCardLinks batchId={batchId} item={product} />
    {product.dispatch?.attention && <OpsQualityPanel key={attempt + ":" + dispatch.providerJobId + ":" + dispatch.attention} batchId={batchId} item={product} />}
    {status.refreshIssue && <SaurusProblem reason={status.refreshIssue} />}
    {issue && (status.bridgeUnavailable ? <p className="my-2 text-sm text-amber-900">상단의 Importer 연결 안내를 확인하세요.</p> : <SaurusProblem reason={issue} />)}
    {mode === "pending" && <SaurusProblem reason="OPS-PENDING" />}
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
          <span className="flex items-center gap-2 break-words text-sm">{v.imageUrl && <img src={v.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-10 w-10 rounded object-cover" />}{v.sourceName}
            {savedNames.has(v.sourceName) && <strong className="shrink-0 text-xs text-teal-800">원장 옵션</strong>}
          </span>
          <input className={field + " col-span-2 sm:col-span-1"} aria-label={v.sourceName + " 판매 옵션명"} maxLength={120} value={draft.groups[i].values[j].displayName}
            onChange={e => change(d => {d.groups[i].values[j].displayName = e.target.value;})} />
        </div>)}
      </div>)}
      {different && <div role="alert" data-option-mismatch className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        <strong>원장과 선택한 옵션이 다릅니다. 제작 전에 포장·수량·규격을 확인하세요.</strong>
        <p className="mt-1 break-words">상품 원장 · {hints.map(h => h.sourceName).join(" / ")}</p>
        <p className="break-words">현재 선택 · {chosen.map(v => v.sourceName).join(" / ")}</p>
      </div>}
      <button className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50" type="button" disabled={busy || !complete || sending} onClick={() => void start()}>
        {sending ? "제작 요청 확인 중…" : "검토 완료 · 제작 시작 (" + dispatch.maxCredits + "크레딧)"}</button>
    </fieldset> : null}
    {(issue || status.refreshIssue || mode === "pending" || job || status.phase === "collecting") &&
      <button type="button" className={control + " mr-2 mt-2"} disabled={busy || sending} onClick={() => void recoverItem(false)}>기존 작업 상태 확인</button>}
    {mode === "resume" && !status.refreshIssue && <button type="button" className={control} disabled={busy || sending} onClick={() => void recoverItem(true)}>같은 상품 수집 창 다시 열기</button>}
    {!status.bridgeUnavailable && (status.phase === "attention" || status.phase === "failed" || slow) && <button type="button" className={control}
      onClick={() => void backgroundRequest(batchId, "focus", attempt).then(r=>setError(r.phase==="missing"?"OPS-MISSING":"")).catch(e => setError(saurusIssue(e).code))}>해당 상품의 수집 창 확인</button>}
    {error && error !== issue && <SaurusProblem reason={error} />}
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
    const refreshIssues = new Map<string,string>();
    let blockedStart = "";
    let startError = "";
    async function tick() {
      let delay = 2000;
      try {
        const {batch,busy,maxCredits,request,onSaved,verifyBridge} = latest.current;
        const rows = batch.products.filter(p => p.stage === "running" && p.dispatch);
        if (busy || (!rows.length && !batch.queuedIds?.length && !tracked.size)) return;
        const rpc = (action:string, attempt:string, fields:Record<string,unknown> = {}) => backgroundRequest(batch.id,action,attempt,fields);
        const call = (action:string, id:string, extra:Record<string,unknown>={}) =>
          request({action,batchId:batch.id,revision:batch.revision,itemIds:[id],maxCredits,...extra});
        for (const attempt of tracked.keys()) {
          if (rows.some(row => row.dispatch!.attempt === attempt)) continue;
          tracked.delete(attempt);
          refreshIssues.delete(attempt);
          if (!active) return;
          void rpc("close",attempt).catch(() => {});
        }
        const next = batch.queuedIds?.[0];
        let bridgeError = "";
        if (rows.some(row => !row.dispatch?.providerJobId) || next) {
          try { await verifyBridge(); }
          catch (cause) { bridgeError = saurusIssue(cause).code; delay = 8000; }
        }
        if (!active) return;
        const snapshots:Record<string,BackgroundStatus> = {};
        let advance = !bridgeError;
        await Promise.all(rows.map(async row => {
          const {attempt,providerJobId} = row.dispatch!;
          if (!tracked.has(attempt)) tracked.set(attempt,0);
          let result:BackgroundStatus;
          if (providerJobId) result = {ok:true,phase:"started"};
          else if (bridgeError) result = {ok:false,phase:"attention",message:bridgeError,bridgeUnavailable:true};
          else {
            try { result = await rpc("read",attempt); }
            catch (cause) { result = {ok:false,phase:"attention",message:saurusIssue(cause).code}; }
          }
          snapshots[attempt] = {...result,refreshIssue:refreshIssues.get(attempt),
            slow:result.phase === "collecting" && Date.now()-Date.parse(row.dispatch!.startedAt) > 120000};
          if (!cardDecision({job:Boolean(providerJobId),pending:confirmPending(attempt),phase:result.phase,
            issue:result.message,sameVersion:!bridgeError}).advance) advance = false;
        }));
        if (!active || latest.current.batch.revision !== batch.revision || latest.current.busy) return;
        latest.current.onStates(snapshots);
        if (Array.from(refreshIssues.values()).some(code=>["OPS-LOGIN","OPS-PROVIDER-AUTH","OPS-NETWORK","OPS-ACCOUNT"].includes(code))) advance = false;
        if (blockedStart !== next) { blockedStart = ""; startError = ""; }
        setError(startError);
        if (next && advance && blockedStart !== next) {
          // A lost start reply is not evidence that the request failed. Never replay it from a timer.
          blockedStart = next;
          try {
            const opened = await call("start",next,{backgroundReview:true});
            if (!active) return;
            onSaved(opened.batch);
            const attempt = opened.batch.products.find(p => p.id === next)?.dispatch?.attempt;
            if (attempt && opened.launchUrl) await rpc("open",attempt,{launch:opened.launchUrl});
          } catch (cause) { startError = saurusIssue(cause).code; throw cause; }
          return;
        }
        // Poll existing dispatches as well as known jobs. One server call per tick, even offline.
        const due = rows.filter(row => {
          const attempt = row.dispatch!.attempt;
          const fast = snapshots[attempt].phase === "started" || confirmPending(attempt);
          return Date.now() - (tracked.get(attempt) || 0) > (fast ? 8000 : 45000);
        }).sort((a,b) => (tracked.get(a.dispatch!.attempt)||0) - (tracked.get(b.dispatch!.attempt)||0))[0];
        if (due) {
          tracked.set(due.dispatch!.attempt,Date.now());
          const attempt = due.dispatch!.attempt;
          try {
            const saved = await call("refresh",due.id);
            refreshIssues.delete(attempt);
            if (active) onSaved(saved.batch);
          } catch (cause) {
            refreshIssues.set(attempt,saurusIssue(cause).code);
            if (active) latest.current.onStates({...snapshots,[attempt]:{...snapshots[attempt],refreshIssue:refreshIssues.get(attempt)}});
          }
        }
      } catch (cause) {
        if (active) setError(saurusIssue(cause).code);
        delay = 8000;
      } finally { if (active) timer = setTimeout(() => void tick(),delay); }
    }
    void tick();
    return () => { active = false; clearTimeout(timer); };
  }, [props.batch.id]);
  return error ? <SaurusProblem reason={error} /> : null;
}
