"use client";

import { useEffect, useRef, useState } from "react";
import { AI_SAURUS_BATCH_API, type AiSaurusBatchProduct } from "@/lib/aiSaurusBulkDetailTypes";

type Gallery = {version:string; resumeAnalysis?:boolean; summary:string; images:{role:string; url:string; label:string; reason:string; failed:boolean}[]};

async function requestQuality(action: string, batchId: string, itemId: string, jobId: string, fields = {}, signal?: AbortSignal) {
  const response = await fetch(AI_SAURUS_BATCH_API, {method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action, batchId, itemIds:[itemId], jobId, ...fields}), signal, cache:"no-store"});
  const result = await response.json();
  if (!response.ok) throw Error(result.message || "최신 검수 결과를 불러와 주세요.");
  return result;
}

export default function OpsQualityPanel({batchId,item}: {batchId:string; item:AiSaurusBatchProduct}) {
  const jobId = item.dispatch?.providerJobId;
  const kind = item.dispatch?.attention;
  const [gallery,setGallery] = useState<Gallery | null>(null);
  const [selected,setSelected] = useState<string[]>([]);
  const [reload,setReload] = useState(0);
  const [error,setError] = useState("");
  const [sending,setSending] = useState(false);
  const [accepted,setAccepted] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    if (!jobId || (kind !== "quality" && kind !== "analysis")) return;
    const abort = new AbortController();
    setGallery(null); setSelected([]); setError("");
    requestQuality("gallery",batchId,item.id,jobId,{},abort.signal).then((value: Gallery) => {
      if (abort.signal.aborted) return;
      setGallery(value); setSelected(value.images.filter(image => image.failed).map(image => image.role));
      setError(""); setAccepted(false);
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [batchId,item.id,jobId,kind,reload]);

  if (kind !== "quality" && kind !== "analysis") return kind ? <p className="text-sm text-amber-900">{kind === "input"
    ? "저장된 원본 자료와 판매 옵션을 확인해 주세요."
    : "이전 AI 호출의 결과가 확인되지 않아 제작이 멈췄습니다. 작업 기록 확인이 필요합니다."}</p> : null;
  const analysis = kind === "analysis";
  async function correct() {
    if (!gallery || !jobId || (analysis ? !gallery.resumeAnalysis : !selected.length) || locked.current || accepted) return;
    locked.current = true; setSending(true); setError("");
    try {
      await requestQuality(analysis ? "resume_analysis" : "correct",batchId,item.id,jobId,{version:gallery.version,roles:selected});
      setAccepted(true);
    } catch(e) { setGallery(null); setError(e instanceof Error ? e.message : "재개 요청을 접수하지 못했습니다."); }
    finally { locked.current = false; setSending(false); }
  }
  return <section aria-label={analysis ? "분석 복구" : "이미지 품질 검수"} className="mt-3 space-y-3 border-t border-slate-200 pt-3">
    <h4 className="font-bold">{analysis ? "저장된 1688 옵션으로 분석 재개" : "이미지 품질 검수"}</h4>
    {gallery?.summary && <p className="text-sm text-slate-700">{gallery.summary}</p>}
    {!gallery && !error && <p role="status" className="text-sm">{analysis ? "이전 호출 기록을 확인하는 중…" : "제작된 이미지를 불러오는 중…"}</p>}
    {analysis && gallery && <p className="text-sm">{gallery.resumeAnalysis
      ? "이전 복구 요청이 옵션 검사에서 멈췄습니다. 기존 제작 건과 선택한 판매 옵션을 이어서 사용합니다."
      : "이전 분석 호출의 결과를 확인해야 합니다. 중복 호출 방지를 위해 재개를 보류했습니다."}</p>}
    {!analysis && gallery && !gallery.images.length && <p role="status">아직 불러올 수 있는 검수 이미지가 없습니다.</p>}
    {!analysis && gallery && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {gallery.images.map(image => <div key={image.role} className={`rounded-lg border p-2 ${image.failed ? "border-amber-400 bg-amber-50" : "border-slate-200"}`}>
        <a href={image.url} target="_blank" rel="noreferrer" aria-label={image.label+" 원본 열기"}>
          <img src={image.url} alt={image.label} referrerPolicy="no-referrer" loading="lazy" className="aspect-square w-full rounded object-contain" />
        </a>
        <strong className="mt-1 block text-xs">{image.label}</strong>
        {image.failed && <label className="mt-1 flex gap-2 text-sm text-amber-950">
          <input type="checkbox" checked={selected.includes(image.role)} disabled={sending || accepted}
            onChange={e => setSelected(ids => e.target.checked ? [...ids,image.role] : ids.filter(id => id !== image.role))} />불합격 · 재제작
        </label>}
        {image.reason && <details className="mt-1 text-xs"><summary className="cursor-pointer">검수 사유</summary>{image.reason}</details>}
      </div>)}
    </div>}
    {accepted ? <p role="status" className="text-sm text-blue-800">{analysis ? "기존 작업의 분석 재개를 접수했습니다." : "부분 재제작을 접수했습니다. 제작 후 전체 이미지를 다시 검수합니다."}</p>
      : gallery && (!analysis || gallery.resumeAnalysis) && <button type="button" disabled={(!analysis && !selected.length) || sending} onClick={() => void correct()}
          className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">
          {sending ? "접수 중…" : analysis ? "저장된 옵션으로 분석 재개" : `선택한 불합격 이미지 ${selected.length}장 다시 제작`}</button>}
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {(!accepted && (error || gallery)) && <button type="button" className="ml-2 text-sm text-blue-800 underline" disabled={sending}
      onClick={() => setReload(value => value+1)}>검수 결과 새로고침</button>}
  </section>;
}
