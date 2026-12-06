"use client";
import { useEffect, useRef, useState } from "react";
import { monthlyPriceBridge } from "@/lib/monthlyPriceBridge";
import { acquireShoplingTurn } from "@/lib/shoplingCardTurn";

type Row = {link:{id:string;key:string}; state:string};
type Props = {draftId:string; month:string; items:Row[]; disabled:boolean; refresh:()=>Promise<void>; activity:(v:boolean)=>void};
export function ReceiptDomeLocalButton(props:Props) {
  const [busy,setBusy]=useState(false), [notice,setNotice]=useState("");
  const [reasons,setReasons]=useState<Record<string,string>>({});
  const running=useRef<AbortController|null>(null);
  const marker="receipt-dome-local:"+props.draftId+":"+props.month;
  async function start() {
    if (running.current) return;
    const ctl=new AbortController(), active=()=>!ctl.signal.aborted;
    running.current=ctl;
    setBusy(true); props.activity(true); setReasons({});
    try {
      const ping=await monthlyPriceBridge("PING",{},5000);
      if (!active()) return;
      if (ping.report?.domeLocal!==true) throw Error("A21 확장 0.5.33 이상을 다시 로드하고 OPS를 새로고침하세요.");
      sessionStorage.setItem(marker,"1");
      const work=props.items.filter(i=>["copy","map"].includes(i.state));
      let ready=0;
      for (const [n,item] of work.entries()) {
        if (!active()) return;
        setNotice(`${n+1}/${work.length} · ${item.link.key} 전용 코드와 기존 연결 확인 중`);
        const turn=await acquireShoplingTurn("receipt","receipt-correction:"+props.draftId+":"+props.month,
          "도매꾹 전용 코드 분리",setNotice,active);
        try {
          if (!active()) return;
          const {report}=await turn.write(()=>monthlyPriceBridge("DOME_SPLIT_LOCAL",{draftId:props.draftId,
            month:props.month,linkId:item.link.id,expectedKey:item.link.key,ticket:turn.correctionTicket},240000),255000);
          if (report?.key!==item.link.key) throw Error("원래 상품의 실행 결과 확인 필요");
          if (report.state==="ready") ready++;
          else if (active()) setReasons(old=>({...old,[item.link.key]:String(report.reason || "기존 결과 확인 필요")}));
        } finally { await turn.close(); }
      }
      if (active()) {setNotice(`처리 대상 ${work.length}건 중 전용 연결 확인 ${ready}건`);await props.refresh();}
    } catch (e) {
      if (active()) setNotice(e instanceof Error ? e.message : "원래 실행 결과 확인 필요");
    } finally {
      if (active()) {
        sessionStorage.removeItem(marker);running.current=null;setBusy(false);props.activity(false);
      }
    }
  }
  const latest=useRef(start);
  useEffect(()=>{latest.current=start;});
  useEffect(()=>{
    if(sessionStorage.getItem(marker)==="1") void latest.current();
    return ()=>{running.current?.abort();running.current=null;};
  },[marker]);
  return <div className="space-y-1">
    <button type="button" className="rounded bg-cyan-300 px-2 py-1 font-bold text-slate-950 disabled:opacity-60"
      disabled={busy || props.disabled} onClick={()=>void start()}>{busy?"도매꾹 전용 연결 처리 중…":"도매꾹 전용 코드 자동 복사·연결 (송신 없음)"}</button>
    <a href="/api/shopling-a21-price-option-resend/download" className="block text-cyan-200 underline">A21 확장 0.5.33 받기</a>
    {notice && <p role="status">{notice}</p>}
    {Object.entries(reasons).map(([key,reason])=><p key={key}>{key} · {reason}</p>)}
  </div>;
}
