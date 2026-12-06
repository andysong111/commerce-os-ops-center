"use client";
import { monthlyPriceBridge } from "./monthlyPriceBridge";
import { MONTHLY_PRICE_EXTENSION_VERSION } from "./monthlyPriceContract";
import { acquireShoplingTurn } from "./shoplingCardTurn";
import { INTERNAL_PRICE_GROUP_MALLS } from "./internalChinaPriceGroupPolicy";
import type { readManualRun } from "./receiptManualStore";
import type { MarketLink } from "./receiptSerialFlow";

type State=Awaited<ReturnType<typeof readManualRun>>;
const labels={parent:"상품 판매중",options:"입고 옵션",price:"쇼핑몰별 판매가",pricedOptions:"가격 반영 후 옵션"};
const compact=(s:string)=>s.normalize("NFKC").replace(/\s/g,"").toLowerCase();
const mallKeys=new Map(Object.values(INTERNAL_PRICE_GROUP_MALLS).flat().map(m=>[compact(m.mallName),m.mallKey]));
for(const [label,key] of [["옥션 ESM","SMALL_00001"],["지마켓 ESM","SMALL_00002"],["카페24(1.9)","SMALL_00014"],["GS샵","SMALL_00005"],["G마켓","SMALL_00002"],["네이버스마트스토어","SMALL_00004"],["카카오스토어","SMALL_00101"],["셀리어스","SMALL_00188"]])mallKeys.set(compact(label),key);
export async function runReceiptSerial(ctx:{draftId:string;month:string}, io:{
  current:()=>Promise<State>; post:(body:object)=>Promise<{fresh?:boolean}>;
  stock:(s:State)=>Promise<void>; price:(s:State)=>Promise<void>;
  active:()=>boolean; notice:(msg:string)=>void; clearanceId?:string;
}){
  const version=await monthlyPriceBridge("PING",{},5000);
  if(version.version!==MONTHLY_PRICE_EXTENSION_VERSION && version.version!=="0.5.32" && version.version!=="0.5.31" && version.version!=="0.5.30")throw Error("아래 A21 확장을 업데이트하고 OPS 화면을 새로고침하세요.");
  let owner=localStorage.getItem("receipt-serial-browser-v1");
  if(!owner){owner=crypto.randomUUID();localStorage.setItem("receipt-serial-browser-v1",owner);}
  let state=await io.current();
  if(state.done || state.priorTransmission || !io.active())return;
  if(!state.serialActive)await io.post({action:"serialStart",scope:state.scope,clearanceId:io.clearanceId});
  let prepared="";
  while(io.active()){
    state=await io.current();
    if(state.done){io.notice("차시 송신·반영 대조를 마쳤습니다.");return;}
    if(state.next==="complete"){
      if(state.verifiedFlow){
        if(state.markets.pending){io.notice("실제 마켓 가격·판매상태 대조 · 남은 "+state.markets.pending+"건");await io.post({action:"marketCheck"});continue;}
        if(state.markets.total && state.markets.verified===state.markets.total)await io.post({action:"marketCheck"});
        else io.notice("송신 종료 · 마켓 반영 확인 필요 "+state.markets.unresolved+"건");
      }else io.notice("묶음 송신이 끝났습니다. 차시 결과를 확인해 주세요.");
      return;
    }
    if(!state.next){
      const key=JSON.stringify([state.scope,state.stock.pending,state.hasRun,state.prices.waiting]);
      if(prepared===key)throw Error("저장 또는 검증이 필요한 상품이 남았습니다. 해당 상품의 원장을 확인하세요.");
      prepared=key;
      if(state.stock.pending.length)await io.stock(state);
      else if(state.priceStorageReady || state.saleReady)await io.price(state);
      else throw Error("실입고 상품과 확정 원가를 확인하세요.");
      continue;
    }
    const stage=state.next,base={scope:state.scope,stage,stageHash:state.nextHash};
    const turn=await acquireShoplingTurn("receipt","serial:"+ctx.draftId,"입고 상품 순차 송신",io.notice,io.active);
    try{
      const current=await io.current();
      if(current.next!==stage || current.nextHash!==base.stageHash)continue;
      const cursor=current.serial;
      if(!cursor){
        const keys=stage==="parent"?current.applicableStock:stage==="options"?current.applicableOptions:current.prices.groups.flatMap(g=>g.keys);
        const rows:MarketLink[]=[];
        async function scan(ids:string[]){
          if(!io.active())throw Error("차시 화면에서 이어가세요.");
          io.notice(labels[stage]+" · 대상 쇼핑몰 조회 "+ids[0]+" ~ "+ids[ids.length-1]);
          const {report}=await turn.price("SERIAL_SCAN",{ids},55000);
          if(report?.overflow && ids.length>1){
            const mid=Math.ceil(ids.length/2);await scan(ids.slice(0,mid));await scan(ids.slice(mid));return;
          }
          if(!Array.isArray(report?.rows) || !report.rows.length)throw Error("A21에서 전체 대상 마켓 행을 조회하지 못했습니다.");
          for(const r of report.rows){
            if(!ids.includes(r.key) || typeof r.mall!=="string")throw Error("조회 상품번호와 연결 행이 다릅니다.");
            rows.push({id:r.id,key:r.key,label:r.mall,mall:mallKeys.get(compact(r.mall)) || r.mall});
          }
        }
        for(let i=0;i<keys.length;i+=25)await scan(keys.slice(i,i+25));
        await io.post({...base,action:"serialPlan",rows});
      }else if(!cursor.batch)await io.post({...base,action:"serialAdvance"});
      else{
        const {token,rows}=cursor.batch;
        await turn.price("SERIAL_INIT",{...ctx,...base,token,owner},30000);
        await io.post({...base,action:"serialPermit",token,owner});
        const start=Date.now();
        while(io.active()){
          io.notice(labels[stage]+" · "+(cursor.sent+1)+"~"+(cursor.sent+rows.length)+" / "+cursor.total+"행 · 원래 송신 결과 확인 중");
          const {report}=await turn.price("SERIAL_POLL",{token},35000);
          if(report?.state==="DONE"){
            await io.post({...base,action:"serialResult",owner,token,receipt:report.receipt});break;
          }
          if(Date.now()-start>30*60_000)throw Error("원래 결과창에서 묶음 종료를 기다리고 있습니다. 같은 브라우저에서 이어가면 이 결과를 다시 확인합니다.");
          await new Promise(resolve=>setTimeout(resolve,1500));
        }
      }
    }finally{await turn.close();}
  }
}
