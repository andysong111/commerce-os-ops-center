"use client";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { readExceptionScan } from "@/lib/receiptExceptionStore";
import type { checkWithdrawnListing } from "@/lib/receiptExceptionWithdrawal";
import { acquireShoplingTurn } from "@/lib/shoplingCardTurn";

type Report=Awaited<ReturnType<typeof readExceptionScan>>;
type Preview=Awaited<ReturnType<typeof checkWithdrawnListing>>;
const button="rounded border border-cyan-700 px-2 py-1 disabled:opacity-50";
export function ReceiptExceptionPanel({draftId,month,locked}:{draftId:string;month:string;locked:boolean}) {
  const [report,setReport]=useState<Report>(),[working,setWorking]=useState(false),[notice,setNotice]=useState("");
  const [previews,setPreviews]=useState<Preview[]>([]),[chosen,setChosen]=useState<string[]>([]);
  const [confirmed,setConfirmed]=useState(false);
  const controller=useRef<AbortController|null>(null);
  const storage="receipt-exception-review:"+draftId+":"+month;
  async function request<T>(action:string,data:Record<string,unknown>,signal?:AbortSignal):Promise<T> {
    const response=await fetch("/api/china-order-manager/receipt-universe/exceptions",{method:"POST",
      headers:{"content-type":"application/json"},body:JSON.stringify({draftId,month,action,...data}),signal});
    const json=await response.json();
    if(!response.ok) throw Error(json.message||"예외 처리 응답을 다시 확인하세요.");
    return json;
  }
  async function work(fn:(signal:AbortSignal)=>Promise<void>) {
    if(controller.current) return;
    const c=new AbortController();controller.current=c;setWorking(true);setNotice("");
    try {await fn(c.signal);}catch(e){if(!c.signal.aborted)setNotice(e instanceof Error?e.message:"예외 처리 상태 확인 필요");}
    finally {if(controller.current===c){controller.current=null;setWorking(false);}}
  }
  const scan=(saved?:string)=>work(async signal=>{
    setPreviews([]);setChosen([]);setConfirmed(false);
    let r=await request<Report>(saved?"status":"start",saved?{id:saved}:{},signal);
    sessionStorage.setItem(storage,r.id);setReport(r);
    while(!r.complete && !signal.aborted){
      r=await request<Report>("advance",{id:r.id},signal);setReport(r);
    }
  });
  const restore=useEffectEvent(()=>{const id=sessionStorage.getItem(storage);if(id)void scan(id);});
  useEffect(()=>{
    const timer=window.setTimeout(()=>restore(),0);
    return ()=>{window.clearTimeout(timer);controller.current?.abort();controller.current=null;};
  },[storage]);
  const pending=report?.withdrawn.filter(p=>p.state!=="Z")??[];
  const disabled=working||locked;
  return <section aria-label="입고 예외 처리" className="space-y-2 rounded border border-cyan-800 p-2">
    <button className={button} disabled={disabled} onClick={()=>void scan()}>미연결 B코드·운영 제외 상품 대조 (송신 없음)</button>
    {report&&<p role="status">{report.day} 등록일까지 {report.done}/{report.total}구간 · 조회 {report.goods}개 상품</p>}
    {notice&&<p role="status">{notice}</p>}
    {report?.complete&&<>
      <details open><summary>미연결 입고 B코드 {report.unlinked.length}개</summary>
        <ul>{report.unlinked.map(o=><li key={o.barcode}>{o.barcode} · {o.name||"출시 원장 미확인"} · {o.status}
          {o.next&&" · "+o.next} {o.item&&<a className="underline" href={"/product-launch-tracker?detailPageItem="+encodeURIComponent(o.item)} target="_blank" rel="noreferrer">출시 상품 열기</a>}
          {o.leads.length>0&&<p>{o.leads.join(", ")}</p>}</li>)}</ul>
      </details>
      <details><summary>전체 샵플링 운영 제외 상품 {report.withdrawn.length}개 · 원장 삭제 상태 {report.withdrawn.length-pending.length}개</summary>
        <ul>{report.withdrawn.map(p=><li key={p.key}>{p.group} · {p.key} · {p.name} · {p.state==="Z"?"삭제 확인":"삭제송신 확인 대상"}</li>)}</ul>
        {pending.length>0&&<button className={button} disabled={disabled} onClick={()=>void work(async signal=>{
          const list:Preview[]=[];setPreviews([]);setChosen([]);setConfirmed(false);
          for(const p of pending) {list.push(await request<Preview>("preview",{id:report.id,key:p.key},signal));setPreviews([...list]);}
        })}>운영 제외 상품의 마켓 연결 확인</button>}
        {previews.map(p=><label className="block" key={p.key}><input type="checkbox" disabled={disabled||!p.proof} checked={chosen.includes(p.key)} onChange={e=>{
          setConfirmed(false);setChosen(e.target.checked?[...chosen,p.key]:chosen.filter(k=>k!==p.key));
        }}/> {p.key} · {p.result} {p.accounts?.join(", ")}</label>)}
        {chosen.length>0&&<><label className="block"><input type="checkbox" disabled={disabled} checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
          선택한 상품의 연결 마켓 전체에 삭제송신을 마쳤습니다.</label>
          <button className={button} disabled={disabled||!confirmed} onClick={()=>void work(async signal=>{
            for(const key of chosen) {
              const turn=await acquireShoplingTurn("receipt","retired-listing:"+key,"운영 제외 원장 삭제 "+key,setNotice,()=>!signal.aborted);
              try {
                const p=previews.find(p=>p.key===key);
                const result=await turn.write(()=>request<Preview>("withdraw",{id:report.id,key,proof:p?.proof,marketDeleteConfirmed:true,ticket:turn.correctionTicket}));
                if(!signal.aborted){
                  setPreviews(old=>old.map(v=>v.key===key?result:v));setChosen(old=>old.filter(k=>k!==key));
                  if(result.result==="샵플링 원장 삭제 확인" || result.result==="샵플링 원장 조회 없음")
                    setReport(old=>old&&({...old,withdrawn:old.withdrawn.map(p=>p.key===key?{...p,state:"Z"}:p)}));
                }
              }finally{await turn.close();}
              if(signal.aborted)break;
            }
            setConfirmed(false);
          })}>삭제송신 확인한 상품만 원장 삭제 ({chosen.length}개)</button></>}
      </details>
    </>}
  </section>;
}
