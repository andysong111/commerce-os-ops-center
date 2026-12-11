"use client";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { readManualRun } from "@/lib/receiptManualStore";
import { acquireShoplingTurn, type ShoplingTurn } from "@/lib/shoplingCardTurn";
import { monthlyPriceBridge } from "@/lib/monthlyPriceBridge";
import { MONTHLY_PRICE_POLICY } from "@/lib/monthlyPriceContract";
import { INTERNAL_PRICE_GROUP_MALLS } from "@/lib/internalChinaPriceGroupPolicy";
import { runReceiptSerial } from "@/lib/receiptSerialRunner";
import { MONTHLY_PRICE_EXTENSION_VERSION } from "@/lib/monthlyPriceContract";
import { FixedSellingCostPanel } from "./FixedSellingCostPanel";
import { ReceiptUniversePanel } from "./ReceiptUniversePanel";

type State = Awaited<ReturnType<typeof readManualRun>>;
const path = "/api/china-order-manager/manual-transmission";
const monthly = "/api/china-order-manager/monthly-price";
const names = new Map(Object.values(INTERNAL_PRICE_GROUP_MALLS).flat().map(m=>[m.mallKey,m.mallName]));
const btn="rounded-md bg-cyan-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-40";
async function request(url:string, body?:object) {
  const res=await fetch(url,{method:body?"POST":"GET",headers:body?{"content-type":"application/json"}:undefined,body:body?JSON.stringify(body):undefined,cache:"no-store"});
  const data=await res.json();
  if (!res.ok || data.ok===false) throw new Error(data.message || data.code || "샵플링 처리 결과를 확인하세요.");
  return data;
}
function CopyKeys({values,label}:{values:string[];label:string}) {
  const input=useRef<HTMLTextAreaElement>(null);
  const [notice,setNotice]=useState("");
  return <div className="my-2"><label className="block">{label} · {values.length}개
    <textarea ref={input} className="mt-1 w-full rounded bg-slate-950 p-2" rows={2} readOnly value={values.join(",")}/></label>
    <button className="underline" onClick={async()=>{try{await navigator.clipboard.writeText(values.join(","));setNotice("복사했습니다.");}catch{input.current?.select();setNotice("Ctrl+C로 복사하세요.");}}}>번호 복사</button> {notice}</div>;
}
export function ManualReceiptPanel({draftId,month,ready,seo,children}:{draftId:string;month:string;ready:boolean;seo?:React.ReactNode;children:React.ReactNode}) {
  const router=useRouter(), mounted=useRef(false), lock=useRef(false);
  const [state,setState]=useState<State|null>(null),[busy,setBusy]=useState(false),[note,setNote]=useState(""),[error,setError]=useState("");
  const [external,setExternal]=useState(false), [checked,setChecked]=useState(false);
  const [clearance,setClearance]=useState<{scope:string;id:string}|null>(null);
  const ctx={draftId,month};
  const refresh=useCallback(async()=>{
    const value=await request(path+"?"+new URLSearchParams({draftId,month}));
    if(mounted.current) setState(value);
    return value as State;
  },[draftId,month]);
  useEffect(()=>{mounted.current=true;if(ready) void refresh().catch(e=>setError(e.message));return()=>{mounted.current=false;};},[ready,refresh]);
  async function run(work:()=>Promise<void>) {
    if(lock.current)return;
    lock.current=true;setBusy(true);setError("");setNote("");
    try{await work();}catch(e){if(mounted.current)setError(e instanceof Error?e.message:"작업 결과를 확인하세요.");}
    finally{if(mounted.current){try{await refresh();}catch{setError(v=>v||"저장된 결과를 다시 조회해 주세요.");}setBusy(false);}lock.current=false;}
  }
  async function prepareStock(current=state) {
    if(!current)return;
    let turn:ShoplingTurn|undefined;
    try{
      turn=await acquireShoplingTurn("receipt","manual-stock:"+draftId,"입고 판매상태 API 저장",setNote,()=>mounted.current);
      const errors:string[]=[];
      for(const code of current.stock.pending){
        if(!mounted.current)break;
        setNote(code+" 상품·옵션 판매상태 저장 및 재조회");
        try{let more=true;while(more && mounted.current){const r=await turn.write(()=>request(path,{...ctx,scope:current.scope,action:"stock",barcode:code}));more=r.more;}}
        catch(e){errors.push(code+" · "+(e instanceof Error?e.message:"재조회 필요"));break;}
      }
      if(errors.length)throw new Error(errors.join(" / "));
    }finally{await turn?.close();}
  }
  async function preparePrices(current=state) {
    if(!current || !(current.priceStorageReady||current.saleReady))return;
    let turn:ShoplingTurn|undefined;
    try{
      turn=await acquireShoplingTurn("price","manual-price:"+draftId,"입고 판매가 API 저장",setNote,()=>mounted.current);
      const api=(action:string,extra:object={})=>request(monthly,{...ctx,policy:MONTHLY_PRICE_POLICY,manualReceipt:true,action,...extra});
      await monthlyPriceBridge("LOGIN_OPEN",{},15000);
      const end=Date.now()+300000;
      while(mounted.current) {
        const {loginState}=await monthlyPriceBridge("LOGIN_STATUS",{},10000);
        if(loginState==="READY")break;
        if(loginState!=="WAITING" || Date.now()>=end)throw new Error("샵플링 로그인 확인 후 가격 저장을 이어가세요.");
        setNote("전용 샵플링 창에서 로그인해 주세요.");
        await new Promise(resolve=>setTimeout(resolve,1500));
      }
      if(!mounted.current)return;
      const snapshot=await api("start");
      const issues:string[]=[];
      for(const initial of snapshot.items) {
        if(!mounted.current)break;
        if((current.verifiedFlow && !current.stock.keys.includes(initial.goodsKey)) || initial.fixedPriceCodes?.length || ["VERIFIED","RESENDING","TRANSMITTED"].includes(initial.state))continue;
        const unchanged=initial.state==="HELD" && initial.plan?.pricingBasis==="RECEIVED_COST" && initial.plan.targets.length>0 && !initial.plan.writes.length && !initial.transmission;
        if(initial.state==="BLOCKED" || (initial.state==="HELD" && !unchanged))continue;
        setNote(initial.goodsKey+" 쇼핑몰별 가격 저장 및 재조회");
        const step=async(action:string)=>{
          const observation=(await turn!.price("READ",{goodsKey:initial.goodsKey})).observation;
          if(!mounted.current)throw new Error("작업창이 닫혔습니다.");
          const call=()=>api(action,{runId:snapshot.run.id,itemId:initial.id,observation});
          return (action==="write"?await turn!.write(call):await call()).item;
        };
        let item=initial;
        if(item.state==="QUEUED")item=await step("prepare");
        while(mounted.current && item.state==="PREPARED"){
          const cursor=item.writeIndex;
          item=await step("write");
          if(item.state==="PREPARED" && item.writeIndex===cursor)throw new Error(initial.goodsKey+" 가격 저장 단계가 변경되지 않았습니다. 원장 확인이 필요합니다.");
        }
        if(mounted.current && (unchanged || ["WRITING","VERIFY_PENDING","UNCERTAIN"].includes(item.state)))item=await step("verify");
        if(item.state==="UNCERTAIN")issues.push(item.goodsKey || initial.goodsKey);
      }
      if(issues.length)throw new Error("원장 재확인 필요 · "+issues.join(", "));
    }finally{await turn?.close();}
  }
  async function record(action:string) {
    if(!state)return;
    const fingerprint=action==="externalComplete"?state.externalHash:state.nextHash;
    await request(path,{...ctx,action,fingerprint,reviewed:checked});
    setChecked(false);
    if(["complete","externalComplete"].includes(action))router.refresh();
  }
  const resumeKey="receipt-live-approved:"+draftId+":"+month;
  const resumed=useRef("");
  async function sendSerial() {
    if(!state)return;
    const serial=()=>runReceiptSerial(ctx,{current:refresh,post:body=>request(path,{...ctx,...body}),
      stock:prepareStock,price:preparePrices,notice:setNote,active:()=>mounted.current,clearanceId:clearance?.id});
    if(state.workflowVersion!==2){await serial();return;}
    if(!navigator.locks)throw Error("이 브라우저에서 차시 실행권을 확인할 수 없습니다.");
    await navigator.locks.request(resumeKey,{ifAvailable:true},async lease=>{
      if(!lease){setNote("같은 차시의 원래 작업창에서 진행 중입니다.");return;}
      sessionStorage.setItem(resumeKey,state.scope);resumed.current=state.scope;
      for(let retry=0;;retry++){
        try{await serial();break;}
        catch(e){
          if(!mounted.current || retry>=3 || !(e instanceof TypeError && /fetch|network/i.test(e.message)))throw e;
          setNote("연결을 복구한 뒤 원래 송신 기록부터 재조회합니다.");
          await new Promise(resolve=>setTimeout(resolve,1500*(2**retry)));
          if(!mounted.current)return;
        }
      }
      if(mounted.current)sessionStorage.removeItem(resumeKey);
    });
  }
  const resume=useEffectEvent(()=>void run(sendSerial));
  useEffect(()=>{
    if(state?.verifiedFlow && state.liveEnabled && !state.done && resumed.current!==state.scope && sessionStorage.getItem(resumeKey)===state.scope){
      resumed.current=state.scope;resume();
    }
  },[state?.verifiedFlow,state?.liveEnabled,state?.done,state?.scope,resumeKey]);
  const next=state?.next;
  const prices=next==="price" || next==="pricedOptions";
  return <section id="monthly-price" className="space-y-3 rounded-xl border border-cyan-600 bg-slate-900 p-4 text-xs leading-5 text-slate-100">
    <h3 className="text-sm font-bold">⑥ 실입고 상품 대조 · 판매중 · 가격 송신</h3>
    <FixedSellingCostPanel onSaved={async()=>{await refresh();}}/>
    {ready && <ReceiptUniversePanel key={draftId+month} draftId={draftId} month={month} onChecked={setClearance}/>}
    {!ready?<p>입고와 실제 비용을 확정하면 시작할 수 있습니다.</p>:!state?<button className={btn} disabled={busy} onClick={()=>void run(async()=>{await refresh();})}>송신 상태 조회</button>:state.done?<p className="text-emerald-300">전송 완료 확인됨 · 다음 단계로 진행할 수 있습니다.</p>:<>
      {state.workflowVersion===2?<p>판매상태·가격 저장 및 재조회 → 상품 판매중 송신 → 옵션 상태·추가금 함께 송신 → 쇼핑몰별 판매가 송신 → 마켓 반영 대조</p>:<p>기존 작업 · 상품 판매중 송신 → 입고 옵션 송신 → 쇼핑몰별 가격 송신 → 가격 반영 후 옵션 송신</p>}
      {state.workflowVersion===2 && !state.liveEnabled && <p>현재는 실입고 전체 대조 테스트를 사용할 수 있습니다. 실제 송신은 운영 검증 후 열립니다.</p>}
      {!state.priorTransmission && next!=="complete" && <div className="space-y-1">
        <button className={btn} disabled={busy || !state.codes.length || (state.workflowVersion===2 && (!state.liveEnabled || (!state.serialActive && clearance?.scope!==state.scope)))} onClick={()=>void run(sendSerial)}>{state.workflowVersion===2?(state.serialActive?"순차 송신 이어가기":"검증된 실입고 상품 순차 송신"):state.serialActive?"200건 묶음 송신 이어가기":"200건씩 순차 자동 송신"}</button>
        <p>{state.workflowVersion===2?"같은 상품의 계정 행만 최대 100개씩 송신합니다. 원래 결과창에서 전부 확인한 뒤 다음 묶음으로 넘어갑니다.":"기존 작업의 200행 묶음을 이어갑니다."}</p>
        {state.serial && <p>현재 단계 {state.serial.sent}/{state.serial.total}행 결과 확인 · 마켓 거절 {state.serial.failed}행</p>}
        <a className="underline" href="/api/shopling-a21-price-option-resend/download">A21 확장 {MONTHLY_PRICE_EXTENSION_VERSION} 받기</a>
      </div>}
      {state.priorTransmission && <p className="text-amber-200">기존 작업표로 이미 송신 중이라면 그 작업표를 계속 사용하세요. 모두 마치면 아래 ‘기존 작업표에서 이어서 처리한 차시’에서 완료를 기록하세요.</p>}
      {state.workflowVersion!==2 && !state.serialActive && state.stock.pending.length>0 && <button className={btn} disabled={busy} onClick={()=>void run(prepareStock)}>상품·옵션 판매중 API 저장 ({state.stock.pending.length} B코드)</button>}
      {!state.serialActive && next==="parent" && <><p>A21에서 상품번호를 조회하고 대상 마켓 행을 선택하세요. 상품 수정전송 → 상품판매상태송신 → 판매중으로 송신하세요.</p><CopyKeys values={state.stock.keys} label="상품 판매중 · 샵플링상품코드"/></>}
      {!state.serialActive && next==="options" && <><p>상품 판매중 송신이 접수된 다중옵션 상품입니다. A21에서 옵션송신을 선택하세요.</p><CopyKeys values={state.stock.optionKeys} label="입고 옵션 · 샵플링상품코드"/></>}
      {state.workflowVersion!==2 && !state.serialActive && state.saleReady && (!state.hasRun || state.prices.waiting.length>0) && <button className={btn} disabled={busy} onClick={()=>void run(preparePrices)}>쇼핑몰별 가격 API 저장·재조회</button>}
      {!state.serialActive && prices && <><p>{next==="price"?"A21 쇼핑몰별 판매가를 선택하고, 표시된 마켓 행만 선택 → 일반내용수정 → 판매가 ‘수정’ → 상품수정 송신":"같은 상품번호와 대상 마켓 행을 선택한 뒤 옵션송신을 실행하세요."}</p>
        {state.prices.groups.map(g=><CopyKeys key={g.malls.join(",")} label={g.malls.map(m=>names.get(m)||m).join(" · ")+" / 샵플링상품코드"} values={g.keys}/>)}</>}
      {!!state.prices.held.length && <details><summary>가격 보류·유지 {state.prices.held.length}상품</summary><p className="break-all">{state.prices.held.join(", ")}</p></details>}
      {!!state.missingKeys.length && <p className="text-amber-300">입고 상품 중 가격 계산 목록에서 빠진 샵플링 상품코드가 있습니다. {state.missingKeys.join(", ")}</p>}
      {next==="complete" && !!state.prices.held.length && <label className="block"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> 가격 보류 상품의 처리 결과와 유지할 가격을 확인했습니다.</label>}
      {state.workflowVersion!==2 && next && (!state.serialActive || next==="complete") && <button className={btn} disabled={busy || (next==="complete" && !!state.prices.held.length && !checked)} onClick={()=>void run(()=>record(next))}>{({parent:"상품 판매중 송신 접수 기록",options:"입고 옵션 송신 접수 기록",price:"가격 송신 접수 기록",pricedOptions:"가격 반영 후 옵션 송신 접수 기록",complete:"전송 완료 확인"})[next]}</button>}
      {next && (!state.serialActive || next==="complete") && <p className="text-slate-300">{next==="complete"?"보류·유지 항목을 검토한 후 이번 차시를 완료하세요.":"각 묶음의 원래 샵플링 송신 결과창을 확인한 후 기록하세요. 마켓별 거절도 송신 이력에 포함합니다."}</p>}
      {state.priorTransmission && <details onToggle={e=>setExternal(e.currentTarget.open)}><summary>기존 작업표에서 이어서 처리한 차시</summary>
        {external && <><label className="block"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> 이 차시의 상품 판매중 → 입고 옵션 → 대상 가격·옵션 송신과 보류 내역을 기존 작업표 및 원래 결과창에서 확인했습니다.</label>
        {!state.externalReady && <p>상품별 가격 저장 및 재조회 후 전송 완료를 기록할 수 있습니다.</p>}
        <button className={btn} disabled={!checked||busy||!state.externalReady} onClick={()=>void run(()=>record("externalComplete"))}>전송 완료 확인 · 기존 작업표</button></>}</details>}
    </>}
    {state?.verifiedFlow && <table className="w-full text-left"><caption className="text-left font-bold">차시 진행 현황</caption><thead><tr><th>단계</th><th>결과 / 대상</th><th>거절·미확인</th></tr></thead>
      <tbody>{(["parent","options","price"] as const).map(stage=>{
        const row=state.serialHistory.find(h=>h.stage===stage);
        return <tr key={stage}><td>{{parent:"상품 판매중",options:"입고 옵션 상태·추가금",price:"쇼핑몰별 판매가"}[stage]}</td><td>{row?row.sent+" / "+row.total:"대상 확인 대기"}</td><td>{row?.failed??"—"}</td></tr>;
      })}<tr><td>마켓 실제 반영</td><td>{state.markets.verified} / {state.markets.total}</td><td>{state.markets.unresolved}</td></tr></tbody></table>}
    {!!state?.serialHistory?.length && <details><summary>단계별 묶음 송신 기록</summary>
      {state.serialHistory.map(h=><p key={h.stage}>{{parent:"상품 판매중",options:"입고 옵션",price:"쇼핑몰별 판매가",pricedOptions:"가격 반영 후 옵션"}[h.stage]} · 결과 확인 {h.sent}/{h.total}행 · 마켓 거절 {h.failed}행</p>)}
    </details>}
    {note && <p role="status">{note}</p>}{error && <p role="alert" className="text-amber-300">{error}</p>}
    {seo}
    {state?.done && children}
  </section>;
}
