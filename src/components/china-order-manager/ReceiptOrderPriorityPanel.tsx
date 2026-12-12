"use client";
import { choosePickingFolder, recentPickingFiles } from "./receiptPickingFolder";
import { useState } from "react";
import { snapshotReferences, type PickReference } from "@/lib/receiptOrderPriority";
import type { orderPriorityReport } from "@/lib/receiptOrderPriorityStore";

type Report = Awaited<ReturnType<typeof orderPriorityReport>>;
export function ReceiptOrderPriorityPanel({draftId,month,locked,showReady}:{
  draftId:string;month:string;locked:boolean;showReady:()=>void;
}) {
  const [report,setReport]=useState<Report>(), [page,setPage]=useState(0);
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[files,setFiles]=useState<File[]>([]);
  const [folderReady,setFolderReady]=useState(false);
  function openRetirementReview() {
    if(!report || locked || busy)return;
    const tab=window.open("about:blank","_blank");
    if(!tab){setError("로컬 작업표를 열 수 있도록 팝업을 허용하세요.");return;}
    tab.opener=null;
    const doc=tab.document;
    // A secure-to-loopback form otherwise strips its Origin in Chrome.
    const policy=doc.createElement("meta");
    policy.name="referrer";policy.content="origin";doc.head.append(policy);
    const form=doc.createElement("form");
    form.method="post";form.action="http://127.0.0.1:18653/review/60";
    const scope=doc.createElement("input");scope.type="hidden";scope.name="scope";
    scope.value=JSON.stringify({draftId,month,replacements:report.replacements,
      rows:report.rows.map(r=>({id:r.id,key:r.goods,mall:r.mallKey,account:r.account,code:r.code}))});
    form.append(scope);doc.body.append(form);form.submit();
  }
  async function compare() {
    setBusy(true);setError("");setReport(undefined);
    try {
      const refs=new Map<string,PickReference>();
      const local=files.length ? files : await recentPickingFiles();
      for(const file of local) {
        if(file.size>8_000_000) throw Error("8MB 이하의 업무센터 피킹표 JSON을 선택하세요.");
        for(const ref of snapshotReferences(JSON.parse(await file.text()))) refs.set(JSON.stringify([ref.key,ref.barcode]),ref);
      }
      const res=await fetch("/api/china-order-manager/receipt-universe/remaining",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({action:"orderPriority",draftId,month,picks:[...refs.values()]})});
      const data=await res.json();
      if(!res.ok) throw Error(data.message || "최근 주문 대조에 실패했습니다.");
      setReport(data);setPage(0);
    } catch(e){setError(e instanceof Error?e.message:"주문·출고 대조 실패");}
    finally{setBusy(false);}
  }
  return <section className="space-y-2 border-t border-slate-700 pt-2" aria-label="주문·출고와 손실 위험">
    <button className="rounded border border-cyan-700 px-2 py-1 disabled:opacity-50" type="button" disabled={locked||busy} onClick={()=>void compare()}>{busy?"주문·출고 대조 중…":"최근 주문·손실 위험 우선 대조 (송신 없음)"}</button>
    <details><summary>로컬 피킹표 함께 대조</summary>
      <button type="button" disabled={busy} onClick={()=>choosePickingFolder().then(()=>{setFolderReady(true);setError("");}).catch(e=>{if(e?.name!=="AbortError") setError(e instanceof Error?e.message:"폴더 연결 실패");})}>{folderReady?"피킹 폴더 변경":"피킹 폴더 연결 (다음 차시에도 사용)"}</button>
      <label>업무센터 picking/snapshots의 JSON 파일 <input type="file" accept=".json" multiple disabled={busy} onChange={e=>setFiles(Array.from(e.target.files??[]))}/></label></details>
    {error&&<p role="alert">{error}</p>}
    {report&&<><p role="status">{report.start} ~ {report.end} · 미해결 {report.rows.length}건 · 주문 있는 판매글 {report.recent}건 · 가격 주의 {report.risk}건 · 확정 변경 {report.ready}건</p>
      {report.rows.length>0&&<button className="rounded border border-cyan-700 px-2 py-1" disabled={locked||busy} type="button" onClick={openRetirementReview}>60일 무주문 판매글 대조·정리 열기 (송신 없음)</button>}
      {report.ready>0&&<button className="rounded border border-cyan-700 px-2 py-1" disabled={locked} onClick={showReady}>확정 변경 목록 보기</button>}
      <details open><summary>판매글별 근거</summary>{report.rows.slice(page*20,page*20+20).map(r=><div key={r.id} className="border-b border-slate-700 py-1">
        <p>{r.name} · {r.goods} · {r.market} {r.account} · {r.code}</p>
        {r.model&&<p>모델 {r.model} {r.photo&&<a className="underline" href={r.photo} target="_blank" rel="noreferrer">상품 사진</a>} · <a className="underline" href={"/product-launch-editor?itemId="+encodeURIComponent(r.item)} target="_blank" rel="noreferrer">옵션별 출고 구성</a></p>}
        {!!r.confirmed.length&&<p>저장된 구성 · {r.confirmed.join(" / ")}</p>}
        <p>주문 {r.orders}행 · 송장 있는 발송완료 {r.shipped}행 · 피킹표 일치 {r.pickLines}행 {r.barcodes.join(", ")}</p>
        <p>{r.ambiguous?"중복 연동으로 주문 귀속 보류 · ":""}{r.risk&&r.risk+" · "}{r.kind}{r.options.length?" · "+r.options.join(", "):""}</p>
      </div>)}
      {report.rows.length>20&&<p><button disabled={!page} onClick={()=>setPage(page-1)}>이전</button> {page+1}/{Math.ceil(report.rows.length/20)} <button disabled={(page+1)*20>=report.rows.length} onClick={()=>setPage(page+1)}>다음</button></p>}</details></>}
  </section>;
}
