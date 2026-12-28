import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { bestVariants, money, registration, retailFor, saving, urls, type Choice, type Product, type Proof } from "@/lib/partnerCatalog";
import { api, download, message, stamp } from "./client";
import s from "./catalog.module.css";

export function Photo({product,partner}:{product:Product;partner:boolean}) {
  const [alternate,setAlternate]=useState<string|null>();
  const src=alternate===undefined ? product.image : alternate;
  async function retry() {
    setAlternate(null);
    if (alternate!==undefined) return;
    const result=await api<{image:string|null}>(partner,{action:"photo",model:product.model}).catch(()=>null);
    if (result?.image && result.image!==product.image) setAlternate(result.image);
  }
  return src
    ? <Image className={s.photo} src={src} alt="" width={52} height={52} unoptimized
        loading="lazy" referrerPolicy="no-referrer" onError={retry}/>
    : <span className={s.photo} aria-label="대표이미지 없음">사진 없음</span>;
}

export function Recommend({peak,observed}:{peak:number;observed?:Product["observed"]}) {
  const text = observed
    ? observed.first+" ~ "+observed.last+" 주문만 비교했어요. "+peak+"월부터 주문이 많아 두 달 전 등록을 추천해요."
    : peak+"월부터 판매가 늘어나는 경향이 있어요. 준비 기간을 고려해 두 달 전 등록을 추천해요.";
  return <span className={s.tip}>
    <button type="button" aria-label={registration(peak)+" 등록 권장. "+text} onClick={e=>e.currentTarget.focus()}>
      {registration(peak)} 등록 권장 <span aria-hidden="true">ⓘ</span>
    </button>
    <span role="tooltip">{text}</span>
  </span>;
}
export function Details({product:p,docs,partner,chosen,close,select,manage}:{
  product:Product; docs:Proof[]; partner:boolean; chosen?:Choice; close:()=>void;
  select:(choice:Choice)=>void; manage:()=>void;
}) {
  const modal=useRef<HTMLDialogElement>(null);
  const [code,setCode]=useState(chosen?.code ?? p.listings[0].code);
  const [b,setB]=useState(chosen?.b ?? p.focusB ?? "");
  const [notice,setNotice]=useState("");
  const [tools,setTools]=useState(false);
  const [copyResult,setCopyResult]=useState("");
  const listing=p.listings.find(l=>l.code===code) ?? p.listings[0];
  const selected=listing.variants.find(v=>v.b===b) ?? listing.variants[0];
  const variants=bestVariants(p.listings);
  const offer=retailFor(p,selected),store=offer?.variant;
  const savingInfo=store ? saving({wholesale:selected.amount,retail:store.amount}) : null;
  const links=urls(listing.code,offer?.listing.code);
  useEffect(()=>{
    const popup=modal.current!;
    popup.showModal();
    return ()=>popup.close();
  },[]);
  return <dialog ref={modal} className={s.modal} aria-labelledby="item-title" onCancel={close}
    onClick={e=>{if(e.target===modal.current) close()}}>
    <section>
      <div className={s.between}>
        <Photo product={p} partner={partner}/>
        <div><small>{p.model} · {p.options ? "옵션 상품" : "단품"}</small><h2 id="item-title">{p.title}</h2></div>
        <button className={s.close} aria-label="상세 닫기" onClick={close}>×</button>
      </div>
      <div className={s.prices}>
        <div><span>도매꾹 · 도매매</span><strong>{money(selected.amount)}</strong>
          <small>{selected.name} 기준</small></div>
        <div><span>자사몰</span><strong>{store ? money(store.amount) : "확인 필요"}</strong>
          {savingInfo ? <small className={savingInfo.diff>0?s.teal:""}>{savingInfo.diff!==0 && money(Math.abs(savingInfo.diff))+" · "}{savingInfo.label}</small>
            : <small>같은 옵션 가격 미확인</small>}</div>
      </div>
      <div className={s.links}>
        {Object.entries(links).map(([label,url])=>url ?
          <a key={label} href={url} target="_blank" rel="noopener noreferrer">{label} ↗</a> :
          <span key={label}>자사몰 미연결</span>)}
      </div>
      <div className={s.between}><h3>{p.options ? "옵션별 판매가" : "단품 판매가"}</h3><small>도매매 상품번호 {listing.code}</small></div>
      <div className={s.variants}>
        {variants.map(({variant:v,code:target})=><button key={v.b} type="button" aria-pressed={selected.b===v.b}
          onClick={()=>{setCode(target);setB(v.b)}}>
          <span><b>{v.name}</b><small>{v.b}</small></span>
          <span><b>{money(v.amount)}</b><small>{v.extra ? "기본가 "+money(v.amount-v.extra)+(v.extra>0?" + ":" − ")+money(Math.abs(v.extra)) : "기본가"}</small></span>
        </button>)}
      </div>
      {p.listings.length>1 && <small>판매 페이지가 나뉜 모델입니다. 옵션을 선택하면 해당 상품번호와 링크가 표시됩니다.</small>}
      {!!(p.season || p.trend || p.peak || p.observed) && <div className={s.season}>
        {p.season && <span>{p.season} 인기</span>}
        {p.observed && <span>{p.observed.season} 강세 · 일부 기간</span>}
        {p.trend && <span>주문 {p.trend}</span>}
        {p.peak && <Recommend peak={p.peak}/>}
        {p.observed && <Recommend peak={p.observed.peak} observed={p.observed}/>}
      </div>}
      {docs.length>0 && <section className={s.docs}><h3>서류 확인</h3>
        {docs.map(d=><div key={d.id} className={s.between}>
          <span>{d.kind} {d.number && <b>{d.number}</b>}</span>
          {d.file && <button className={s.textButton} onClick={()=>download(partner,d).catch(e=>setNotice(message(e)))}>서류 받기 ↓</button>}
        </div>)}
      </section>}
      {!partner && <button className={s.textButton} onClick={manage}>이 모델 인증서류 관리</button>}
      <small className={s.check}>{stamp(listing.checked)} 판매 확인 · 도매매 1개부터{listing.minimum ? " · 도매꾹 "+listing.minimum+"개부터" : ""}</small>
      {notice && <p role="status">{notice}</p>}
      {tools && <section id="saurus-tools" className={s.docs} aria-label="AI 사우루스 도구">
        <div className={s.between}><h3>AI 사우루스</h3>
          <button type="button" className={s.textButton} onClick={async()=>{
            try {await navigator.clipboard.writeText(p.title);setCopyResult("상품명을 복사했습니다.")}
            catch {setCopyResult("상품명을 직접 복사해 주세요. "+p.title)}
          }}>상품명 복사</button>
        </div>
        <div className={s.links}>
          <a href="https://ai-saurus.com/kr/app" rel="noopener noreferrer" target="_blank">상세페이지 제작 ↗</a>
          <a href="https://ai-saurus.com/kr/videos" rel="noopener noreferrer" target="_blank">상품 영상 ↗</a>
          <a href="https://ai-saurus.com/kr/keywords" rel="noopener noreferrer" target="_blank">키워드 찾기 ↗</a>
        </div>
        <small>상세페이지는 1688 원본 링크로, 키워드는 상품명으로 시작하세요.</small>
        {copyResult && <small role="status">{copyResult}</small>}
      </section>}
      {!store && <small>자사몰에서 같은 상품이나 옵션을 확인할 수 없어 번호 복사가 제한됩니다.</small>}
      <div className={s.actions}>
        <button type="button" aria-expanded={tools} aria-controls="saurus-tools" onClick={()=>{
          setTools(!tools);setCopyResult("");
          if(!tools) requestAnimationFrame(()=>document.getElementById("saurus-tools")?.scrollIntoView({block:"nearest"}));
        }}>{tools?"도구 닫기":"AI 사우루스"}</button>
        <button className={s.primary} disabled={!store} onClick={()=>select({code:listing.code,b:selected.b})}>
          {!store ? "자사몰 미확인" : chosen?.code===listing.code && chosen.b===selected.b ? "담기 취소" : chosen ? "이 옵션으로 변경" : "상품 담기"}
        </button>
      </div>
    </section>
  </dialog>;
}
