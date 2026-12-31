"use client";

import SaurusProblem from "./SaurusProblem";
import { saurusIssue } from "@/lib/aiSaurusBulkDetailDiagnostics";
import { useEffect, useRef, useState } from "react";
import { AI_SAURUS_BATCH_API, type AiSaurusBatchProduct } from "@/lib/aiSaurusBulkDetailTypes";

type Gallery = {version:string; petRoles?:string[]; coverAuditVersion?:string; continueVersion?:string; resumeAnalysis?:boolean; summary:string; images:{role:string; url:string; label:string; reason:string; failed:boolean}[]};

const dogScenes = ["checkpoint_detail_hook","checkpoint_detail_usage_filler_1","checkpoint_detail_usage_filler_2"];
function dogRepairReady(gallery:Gallery) {
  return /^pet-[A-Za-z0-9_-]{43}$/.test(gallery.version) && !gallery.continueVersion &&
    !gallery.resumeAnalysis && Array.isArray(gallery.petRoles) && gallery.petRoles.length===3 &&
    gallery.images.length===9 && new Set(gallery.images.map(i=>i.role)).size===9 &&
    dogScenes.every(role=>gallery.petRoles?.includes(role) && gallery.images.some(i=>i.role===role && i.url)) &&
    gallery.images.every(i=>i.failed===false);
}

async function requestQuality(action: string, batchId: string, itemId: string, jobId: string, fields = {}, signal?: AbortSignal) {
  const response = await fetch(AI_SAURUS_BATCH_API, {method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({action, batchId, itemIds:[itemId], jobId, ...fields}), signal, cache:"no-store"});
  if (response.status === 401) throw Error("OPS-LOGIN");
  const result = await response.json().catch(()=>null);
  if (!result || typeof result !== "object" || (action === "gallery" && response.ok && !Array.isArray(result.images)))
    throw Error("OPS-REPLY");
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
  const [accepted,setAccepted] = useState("");
  const locked = useRef(false);
  useEffect(() => {
    if (!jobId || (kind !== "quality" && kind !== "analysis")) return;
    const abort = new AbortController();
    requestQuality("gallery",batchId,item.id,jobId,{},abort.signal).then((value: Gallery) => {
      if (abort.signal.aborted) return;
      setGallery(value);
      setError(""); setAccepted("");
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [batchId,item.id,jobId,kind,reload]);

  if (kind !== "quality" && kind !== "analysis") return kind ? <p className="text-sm text-amber-900">{kind === "input"
    ? "저장된 원본 자료와 판매 옵션을 확인해 주세요."
    : "이전 AI 호출의 결과가 확인되지 않아 제작이 멈췄습니다. 작업 기록 확인이 필요합니다."}</p> : null;
  const analysis = kind === "analysis";
  const scoped = !!gallery && (gallery.petRoles!==undefined || /^pet-/.test(gallery.version));
  const petRepair = !analysis && !!gallery && scoped && dogRepairReady(gallery);
  const canCorrect = !analysis && !scoped && !!gallery?.images.some(image => image.failed);
  const held = scoped ? !petRepair : !analysis && !!gallery && !gallery.continueVersion && !canCorrect;
  const coverAudit = canCorrect && !gallery?.continueVersion && /^audit-[a-zA-Z0-9_-]{43}$/.test(gallery?.coverAuditVersion??"") &&
    gallery?.images.filter(image=>image.role===dogScenes[0] && image.failed && image.url).length===1;
  async function submit(action: "use_images" | "correct" | "resume_analysis" | "audit") {
    if (!gallery || !jobId || locked.current || accepted || held) return;
    if (action === "use_images" && (!gallery.continueVersion || selected.length)) return;
    if (scoped && (!petRepair || action!=="correct")) return;
    if (action==="audit" && (!coverAudit || selected.length)) return;
    if (action === "correct" && !petRepair && !selected.length) return;
    locked.current = true; setSending(true); setError("");
    try {
      const version = action === "use_images" ? gallery.continueVersion : gallery.version;
      if (action==="audit") {
        await requestQuality("correct",batchId,item.id,jobId,{version:gallery.coverAuditVersion,roles:[dogScenes[0]]});
      } else {
        await requestQuality(action,batchId,item.id,jobId,{version,roles:action === "correct" ? (petRepair ? gallery.petRoles : selected) : []});
      }
      setAccepted(action);
    } catch(e) { setGallery(null); setError(e instanceof Error ? e.message : "재개 요청을 접수하지 못했습니다."); }
    finally { locked.current = false; setSending(false); }
  }
  return <section aria-label={analysis ? "분석 복구" : "이미지 품질 검수"} className="mt-3 space-y-3 border-t border-slate-200 pt-3">
    <h4 className="font-bold">{analysis ? "저장된 1688 옵션으로 분석 재개" : "이미지 품질 검수"}</h4>
    {held ? <div role="alert" className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      <strong>상세페이지 조립 보류</strong>
      {gallery?.summary && <p>{gallery.summary}</p>}
      <p>현재 조립하거나 다시 제작할 수 없습니다. 기존 작업과 이미지는 유지됩니다.</p>
    </div> : <>
      {!analysis && gallery?.continueVersion && <p className="text-sm text-slate-700">현재 이미지를 그대로 사용하면 추가 AI 생성 없이 상세페이지를 조립합니다.</p>}
      {canCorrect && !coverAudit && <p className="text-sm text-slate-700">확인 필요로 표시된 사진 중 다시 만들 이미지를 선택하세요.</p>}
      {coverAudit && <p className="text-sm text-blue-950">첫 이미지 위아래에 사람이 전혀 없는 경우, 사진을 선택하지 않고 아래에서 한 번만 재검수할 수 있습니다.</p>}
      {gallery?.summary && <p className="text-sm text-slate-700">{gallery.summary}</p>}
      {petRepair && <div className="rounded-lg bg-blue-50 p-3 text-sm text-blue-950">
        <strong>기존 9장 중 3장만 교체 · 추가 크레딧 0 · 외부 AI 비용 발생</strong>
        <p>반려견용 상품인지 확인해 주세요. 첫 이미지와 사용 장면 2장에만 강아지를 넣고 나머지 6장은 유지합니다. 보정 후 9장 모두 아동 등장 여부를 다시 검사합니다.</p>
      </div>}
    </>}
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
        {petRepair && <span className={dogScenes.includes(image.role) ? "block rounded bg-blue-100 p-1 text-xs font-semibold text-blue-950" : "block text-xs text-slate-500"}>
          {dogScenes.includes(image.role) ? "강아지 장면으로 교체" : "기존 이미지 유지"}</span>}
        {canCorrect && image.failed && <label className="mt-1 flex gap-2 text-sm text-amber-950">
          <input type="checkbox" checked={selected.includes(image.role)} disabled={sending || Boolean(accepted)}
            onChange={e => setSelected(ids => e.target.checked ? [...ids,image.role] : ids.filter(id => id !== image.role))} />확인 필요 · 다시 제작할 이미지 선택
        </label>}
        {image.reason && <details className="mt-1 text-xs"><summary className="cursor-pointer">검수 사유</summary>{image.reason}</details>}
      </div>)}
    </div>}
    {accepted ? <p role="status" className="text-sm text-blue-800">{accepted === "use_images"
      ? "상세페이지 조립을 접수했습니다. 완성본은 승인 대기에서 확인해 주세요."
      : accepted==="audit" ? "사진 변경 없이 재검수를 접수했습니다. 판정이 불확실하면 승인이 계속 보류됩니다."
      : analysis ? "기존 작업의 분석 재개를 접수했습니다." : "부분 재제작을 접수했습니다. 제작 후 전체 이미지를 다시 검수합니다."}</p>
      : gallery && !held && <div className="flex flex-wrap items-center gap-2">
        {!analysis && gallery.continueVersion && <button type="button" disabled={sending || selected.length > 0}
          onClick={() => void submit("use_images")} className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">
          현재 이미지로 상세페이지 제작 계속</button>}
        {petRepair && <button type="button" disabled={sending} onClick={()=>void submit("correct")}
          className="rounded-lg bg-blue-700 px-3 py-2 text-sm font-bold text-white disabled:opacity-50">반려견용 3장 보정</button>}
        {coverAudit && <div className="w-full space-y-2 rounded-lg border border-blue-300 bg-blue-50 p-3 text-sm">
          <strong>사진 변경 없이 첫 이미지 단독 검사와 전체 검사를 함께 진행합니다.</strong>
          <p>추가 크레딧 0 · 외부 AI 검수 비용 발생 · 1회 한정</p>
          <button type="button" disabled={sending || selected.length>0} onClick={()=>void submit("audit")}
            className="rounded-lg bg-blue-700 px-3 py-2 font-bold text-white disabled:opacity-50">사람 없음 확인 · 사진 그대로 재검수</button>
        </div>}
        {!analysis && !petRepair && !canCorrect && !gallery.continueVersion && gallery.images.length > 0 && <p className="text-sm text-amber-900">조립에 필요한 이미지 확인을 마치지 못했습니다. 검수 결과를 새로고침해 주세요.</p>}
        {(canCorrect || (analysis && gallery.resumeAnalysis)) && <button type="button" disabled={(!analysis && !selected.length) || sending}
          onClick={() => void submit(analysis ? "resume_analysis" : "correct")} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold disabled:opacity-50">
          {analysis ? "저장된 옵션으로 분석 재개" : `선택한 이미지 ${selected.length}장 다시 제작`}</button>}
      </div>}
    {error && (saurusIssue(error).code === "OPS-UNKNOWN"
      ? <p role="alert" className="text-sm text-rose-800">{error}</p> : <SaurusProblem reason={error} />)}
    {(!accepted && (error || gallery)) && <button type="button" className="ml-2 text-sm text-blue-800 underline" disabled={sending}
      onClick={() => {
        setGallery(null); setSelected([]); setError("");
        setReload(value => value+1);
      }}>검수 결과 새로고침</button>}
  </section>;
}
