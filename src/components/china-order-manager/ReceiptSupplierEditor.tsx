"use client";

import { useEffect, useRef, useState } from "react";
import { monthlyPriceBridge } from "@/lib/monthlyPriceBridge";
import { acquireShoplingTurn } from "@/lib/shoplingCardTurn";

type Item = {id:string; key:string; before:string; after:string};
type Props = {draftId:string; month:string; jobId:string; items:Item[]; disabled:boolean; activity:(value:boolean)=>void};

export function ReceiptSupplierEditor(props: Props) {
  const {draftId,month,jobId,items} = props;
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState("");
  const [results,setResults] = useState<Record<string,string>>({});
  const running = useRef<AbortController | null>(null);
  const marker = "receipt-local-supplier:" + jobId;
  const download = "/api/shopling-a21-price-option-resend/download";
  async function start() {
    if (running.current) return;
    const controller = new AbortController();
    running.current = controller;
    const active = () => !controller.signal.aborted;
    setBusy(true);
    props.activity(true);
    setResults({});
    let confirmed = 0;
    try {
      const ping = await monthlyPriceBridge("PING",{},5000);
      if (!active()) return;
      if (ping.report?.supplierEditor !== true) throw Error("A21 확장 0.5.33 이상으로 업데이트하고 OPS를 새로고침하세요.");
      sessionStorage.setItem(marker,"running");
      for (const [index,item] of items.entries()) {
        if (!active()) return;
        setNotice(`${index+1}/${items.length} · ${item.key} 확인 중`);
        const turn = await acquireShoplingTurn("receipt","receipt-correction:" + draftId + ":" + month,
          "입고 상품 자사코드 자동 수정",setNotice,active);
        try {
          if (!active()) return;
          const reply = await turn.write(() => monthlyPriceBridge("SUPPLIER_EDIT", {
            draftId,month,jobId,linkId:item.id,expectedKey:item.key,ticket:turn.correctionTicket,
          },180000),195000);
          const report = reply.report;
          if (!report || report.key !== item.key || !["confirmed","held"].includes(String(report.state)))
            throw Error("원래 상품의 처리 결과 재조회 필요");
          if (report.state === "confirmed") confirmed++;
          if (active()) setResults(old => ({...old,[item.id]:report.state === "confirmed" ? "원장 확인" : String(report.reason || "기존 결과 확인 필요")}));
        } finally { await turn.close(); }
      }
      if (active()) setNotice(`원장 확인 ${confirmed}/${items.length}건 · 확인 필요 ${items.length-confirmed}건`);
    } catch (error) {
      if (active()) setNotice(error instanceof Error ? error.message : "확장 연결을 확인하세요.");
    } finally {
      if (active()) {
        sessionStorage.removeItem(marker);
        setBusy(false);
        props.activity(false);
        running.current=null;
      }
    }
  }
  const latest = useRef(start);
  useEffect(() => {latest.current=start;});
  useEffect(() => {
    if (sessionStorage.getItem(marker)==="running") void latest.current();
    return () => {running.current?.abort();running.current=null;};
  }, [marker]);
  return <div className="space-y-2">
    <button type="button" className="rounded bg-cyan-300 px-2 py-1 text-slate-950 disabled:opacity-60"
      disabled={busy || props.disabled} onClick={()=>void start()}>
      {busy ? "자사상품코드 수정 중…" : `자사상품코드 자동 수정 (${items.length}건 · 송신 없음)`}
    </button>
    <a className="block text-cyan-200 underline" href={download}>A21 확장 0.5.33 받기</a>
    <p>중복확인 후 한 건씩 저장합니다. 이미 수정한 상품은 원장을 조회해 확인합니다.</p>
    {notice && <p role="status">{notice}</p>}
    <details><summary>상품별 수정값과 결과 ({items.length}건)</summary>
      {items.map(item=><p key={item.id}><a className="underline" target="_blank" rel="noreferrer"
        href={"https://kt.shopling.co.kr/prod/prodInfo.phtml?mode=modify&opt_mode=modify&popup=Y&prod_id="+item.key}>
        {item.key} 상품수정 열기</a> · {item.before} → {item.after} {results[item.id] && "· "+results[item.id]}</p>)}
    </details>
  </div>;
}
