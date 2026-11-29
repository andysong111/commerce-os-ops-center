"use client";
import { useEffect, useState } from "react";
import type { SaurusCardLink } from "@/lib/aiSaurusBulkDetailLinks";
import { AI_SAURUS_BATCH_API, type AiSaurusBatchProduct } from "@/lib/aiSaurusBulkDetailTypes";

export default function AiSaurusCardLinks({ batchId, item }: { batchId: string; item: AiSaurusBatchProduct }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{links:SaurusCardLink[]; bCodes:string[]} | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setData(null);
    setError("");
    const params = new URLSearchParams({batch: batchId, links: item.id});
    void fetch(AI_SAURUS_BATCH_API + "?" + params, {cache:"no-store", signal:controller.signal})
      .then(async response => {
        const body = await response.json();
        if (!response.ok || !Array.isArray(body.links)) throw Error(body.message || "저장된 링크를 불러오지 못했습니다.");
        if (!controller.signal.aborted) setData(body);
      }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [open, batchId, item.id, item.stage, item.manualImageSavedAt]);
  return <details className="mt-2 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="w-fit cursor-pointer rounded py-1 font-semibold text-blue-800 focus-visible:outline-2">저장된 링크 보기</summary>
    {open && <div className="mt-1 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
      {error ? <p role="alert">{error}</p> : !data ? <p role="status">링크를 불러오는 중입니다.</p> : <>
        {data.bCodes.length > 0 && <p className="text-xs font-bold text-slate-600">B코드 {data.bCodes.join(" · ")}</p>}
        {(["상품 링크", "저장된 이미지"] as const).map(group => {
          const rows = data.links.filter(link => link.group === group);
          return <div key={group}><h4 className="text-xs font-bold text-slate-700">{group}</h4>
            {rows.length ? <ul className="mt-1 space-y-1">{rows.map((link,i) => <li key={i} className="grid gap-x-2 sm:grid-cols-[minmax(9rem,auto)_1fr]">
              <span>{link.label}</span><a href={link.url} target="_blank" rel="noopener noreferrer"
                className="break-all text-blue-800 underline">{link.url}</a></li>)}</ul> :
              <p className="mt-1 text-xs text-slate-500">저장된 주소가 없습니다.</p>}
          </div>;
        })}
      </>}
    </div>}
  </details>;
}
