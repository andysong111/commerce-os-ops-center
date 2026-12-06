"use client";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { remainingFilters, type RemainingFilter, type RemainingScope } from "@/lib/receiptUniverseRemainingFilters";
import type { remainingReport } from "@/lib/receiptUniverseRemainingStore";
import { ReceiptCorrectionExecutionPanel } from "./ReceiptCorrectionExecutionPanel";
import { ReceiptExceptionPanel } from "./ReceiptExceptionPanel";

type Report = Awaited<ReturnType<typeof remainingReport>>;
export function ReceiptRemainingPanel({draftId,month,refreshing,refreshAudit,completed}:{
  draftId:string; month:string; refreshing:boolean; refreshAudit:()=>Promise<boolean|undefined>; completed?:string;
}) {
  const [report,setReport]=useState<Report>(),[busy,setBusy]=useState(false),[sending,setSending]=useState(false);
  const [filter,setFilter]=useState<RemainingFilter>("전체"),[page,setPage]=useState(0),[error,setError]=useState("");
  const [range,setRange]=useState<RemainingScope>("waiting");
  const request=useRef<AbortController|null>(null);
  const stored="receipt-remaining-open:"+draftId+":"+month;
  async function show(f:RemainingFilter="전체",p=0,allowRefresh=false,selected:RemainingScope=range) {
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller; setBusy(true); setError("");
    const read=()=>fetch("/api/china-order-manager/receipt-universe/remaining?"+new URLSearchParams({draftId,month,filter:f,page:String(p),range:selected}),
      {cache:"no-store",signal:controller.signal});
    try {
      sessionStorage.setItem(stored,selected);
      let response=await read();
      if(response.status===428 && allowRefresh) {
        if (!await refreshAudit()) throw Error("전체 대조 진행 상태를 확인하세요.");
        response=await read();
      }
      const data=await response.json();
      if(!response.ok) throw Error(data.message || "잔여 상품 대조 실패");
      if(!controller.signal.aborted){ setReport(data);setRange(selected);setFilter(f);setPage(p);return data as Report; }
    } catch(e) {
      if(!controller.signal.aborted){setError(e instanceof Error?e.message:"조회 실패"); setReport(undefined);}
    } finally {
      if(request.current===controller){setBusy(false);request.current=null;}
    }
  }
  async function reconcileLedger() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);setError("");
    try {
      const response=await fetch("/api/china-order-manager/receipt-universe/remaining",{method:"POST",
        headers:{"content-type":"application/json"},body:JSON.stringify({draftId,month,action:"recordLedger"}),signal:controller.signal});
      const result=await response.json();
      if(!response.ok || !result.report?.ledger?.recorded) throw Error(result.message || "6단계 대조 기록 확인 필요");
      if(controller.signal.aborted) return;
      sessionStorage.setItem(stored,"ledger");
      setReport(result.report);setRange("ledger");setFilter("남은 항목");setPage(0);
    } catch(e) {if(!controller.signal.aborted) setError(e instanceof Error ? e.message : "대조 실패");}
    finally {if(request.current===controller){request.current=null;setBusy(false);}}
  }
  const restore=useEffectEvent(()=>{
    const saved=sessionStorage.getItem(stored);
    if(saved&&!request.current&&!sending) void show(saved==="ledger"?"남은 항목":"전체",0,false,saved==="ledger"?"ledger":saved==="cycle"?"cycle":"waiting");
  });
  useEffect(()=>{restore();},[stored,completed]);
  useEffect(()=>()=>request.current?.abort(),[]);
  const locked=busy||sending||refreshing;
  const button="rounded border border-cyan-700 px-2 py-1 disabled:opacity-50";
  return <section className="space-y-2 rounded border border-cyan-700 p-2" aria-label="잔여 상품 마켓 대조">
    <button type="button" className={button} disabled={locked} onClick={()=>void show("전체",0,true)}>
      {busy?"잔여 계정 대조 중…":"잔여 상품 전 마켓 계정 대조 (송신 없음)"}</button>
    <button type="button" className={button} disabled={locked} onClick={()=>void reconcileLedger()}>대기 원장 전체 대조·완료 기록 연결</button>
    {error&&<p role="alert">{error}</p>}
    {report&&<>
      <p role="status">{report.goods}개 상품 · {report.accounts.length}개 마켓 계정 · {report.links}개 연동 · 연동 없음 {report.missing.length}개 상품</p>
      <p>마켓 조회 기준 {new Date(report.checkedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}. {range==="waiting" ? "기존 처리 상품의 다른 계정 "+report.siblingLinks+"개는 차시 전체에서 확인할 수 있습니다." : range==="ledger" ? "가격 대기 원장의 모든 상품과 마켓 계정이 대상입니다." : "차시 전체 계정을 표시합니다."}</p>
      <button type="button" className={button} disabled={locked} onClick={()=>void show("전체",0,false,range==="waiting"?"cycle":"waiting")}>{range==="waiting"?"차시 전체 계정 보기":"잔여 상품만 보기"}</button>
      <button type="button" className={button} disabled={locked} aria-pressed={filter==="남은 항목"}
        onClick={()=>void show("남은 항목",0)}>남은 항목 보기 (저장 기록) · {report.totals["남은 항목"]??0}건</button>
      {report.ledger && <p role="status">실제 반영 확인 {report.ledger.matched}건 · {report.ledger.recorded?"6단계 기록 연결 완료":"대조 기록 갱신 필요"} · {report.ledger.complete && report.ledger.recorded?"6단계 마감 요건 충족":"자금 마감 대기"}</p>}
      <ReceiptExceptionPanel key={stored} draftId={draftId} month={month} locked={locked}/>
      <div className="flex flex-wrap gap-1">{remainingFilters.map(f=><button type="button" key={f} className={button} disabled={locked}
        aria-pressed={f===filter} onClick={()=>void show(f,0)}>{f} {f==="전체"?report.links:report.totals[f]||0}</button>)}</div>
      <details><summary>마켓 계정별 대조 결과</summary><ul>{report.accounts.map(a=><li key={a.market+"|"+a.account}>{a.market} · {a.account} · {a.links}건 중 일치 {a.matched}건 · 확정 변경 {a.ready}건</li>)}</ul></details>
      {(filter==="연동 없음"||filter==="전체"||filter==="남은 항목")&&report.missing.length>0&&<p>연동을 찾지 못한 상품코드 · {report.missing.join(", ")}</p>}
      {range==="cycle" && !!report.unlinkedBarcodes?.length && <details><summary>입고 B코드 중 마켓 연동을 확인할 수 없는 품목 {report.unlinkedBarcodes.length}개</summary>
        <p>{report.unlinkedBarcodes.join(", ")}</p><p>입고 옵션과 연결된 판매글을 먼저 확인합니다. 기존 판매글이 확인될 때까지 가격 송신을 보류합니다.</p></details>}
      <div className="max-h-64 overflow-auto">{report.rows.map(r=><div key={r.id} className="border-t border-slate-700 py-1">
        <p>{r.name} · {r.key} · {r.market} {r.account} · {r.code}</p>
        <p>{r.kind} · 판매중 {r.parent} · 옵션 {r.options} · 가격 {r.price}</p>
        <p>조회가 {r.base===null?"미확인":r.base+"원"} · 정책가 {r.target===null?"미확정":r.target+"원"} · {r.reason}</p>
      </div>)}</div>
      {report.total>35&&<div><button className={button} disabled={locked||!page} onClick={()=>void show(filter,page-1)}>이전</button> {page+1} / {Math.ceil(report.total/35)} <button className={button} disabled={locked||(page+1)*35>=report.total} onClick={()=>void show(filter,page+1)}>다음</button></div>}
      <ReceiptCorrectionExecutionPanel key={report.activeAudit||report.auditId} draftId={draftId} month={month} recovery="remaining" auditId={report.activeAudit||report.auditId}
        previewBusy={busy||refreshing} blockNew={report.active||!report.ids.length} activity={setSending}
        onCompleted={()=>range==="ledger"?void reconcileLedger():void show(filter,page)}
        getProof={async()=>{const fresh=await show(filter,page);if(!fresh||fresh.active||!fresh.ids.length||fresh.auditId!==report.auditId) throw Error("확정 변경 대상을 다시 확인하세요.");return fresh;}}/>
    </>}
  </section>;
}
