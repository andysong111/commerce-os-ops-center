"use client";

import { useEffect, useRef, useState } from "react";
import { Login } from "./Accounts";
import { Guide } from "./Guide";
import { bestVariants, copyChoice, documentKinds, seasons, filterCatalog, guideHidden, initialFilter, keepChoices, priceRange, retailFor, saving, type Catalog, type Choice, type Filter, type Product } from "@/lib/partnerCatalog";
import { Details, Photo, Recommend } from "./Details";
import { Management } from "./Management";
import { account, api, message, stamp } from "./client";
import s from "./catalog.module.css";

type Picked = Record<string,Choice>;
function Search({value:f,set}:{value:Filter;set:(value:Filter)=>void}) {
  const change=(data:Partial<Filter>)=>set({...f,...data});
  const select=(name:"options"|"kind"|"season",title:string,values:readonly string[])=>(
    <select value={f[name]} aria-label={title} onChange={e=>change({[name]:e.target.value})}>
      <option value="">{title} 전체</option>
      {values.map(v=><option key={v} value={v}>{v==="전체"?"서류 있는 상품":v}</option>)}
    </select>);
  return <section className={s.filters} aria-label="상품 조건">
    <div className={s.search}>
      <svg width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.8" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10" cy="10" r="7"/><path d="m15.5 15.5 6 6"/></svg>
      <input type="search" aria-label="상품 검색" value={f.q} onChange={e=>change({q:e.target.value})}
        placeholder="상품명, 모델번호, B코드, 상품번호"/>
    </div>
    <div className={s.filterRow}>
      {select("options","옵션",["옵션 있음","단품"])}
      {select("season","시즌",seasons)}
      {select("kind","서류",["전체",...documentKinds])}
      <div className={s.range}>
        <select aria-label="가격 기준" value={f.store?"자사몰":"도매가"} onChange={e=>change({store:e.target.value==="자사몰"})}>
          <option>도매가</option><option>자사몰</option>
        </select>
        <input aria-label="최저 가격" placeholder="최저" value={f.low} maxLength={9} inputMode="numeric" onChange={e=>change({low:e.target.value.replace(/\D/g,"")})}/>~
        <input aria-label="최고 가격" placeholder="최고" value={f.high} maxLength={9} inputMode="numeric" onChange={e=>change({high:e.target.value.replace(/\D/g,"")})}/>원
      </div>
      <label><input type="checkbox" checked={f.cheap} onChange={e=>change({cheap:e.target.checked})}/> 자사몰이 저렴한 상품</label>
      <button className={s.textButton} onClick={()=>set(initialFilter)}>초기화</button>
    </div>
  </section>;
}

export default function PartnerCatalog({partner}:{partner:boolean}) {
  const [data,setData]=useState<Catalog|null>(null);
  const [failure,setFailure]=useState("");
  const invite=useRef("");
  const transfer=useRef<ReturnType<typeof account>|null>(null);
  const [loginMessage,setLoginMessage]=useState("");
  const [enroll,setEnroll]=useState<string|null>(null);
  const [filter,setFilter]=useState(initialFilter);
  const [detail,setDetail]=useState<Product|null>(null);
  const [open,setOpen]=useState(!partner);
  const [target,setTarget]=useState("");
  const [chosen,setChosen]=useState<Picked>({});
  const [only,setOnly]=useState(false);
  const [limit,setLimit]=useState(50);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState("");
  const [copyText,setCopyText]=useState("");
  const [guide,setGuide]=useState(false);
  const [updateNote,setUpdateNote]=useState("");
  const lastPoll=useRef(0);
  useEffect(()=>{
    let ignore=false;
    if(partner && location.hash.startsWith("#saurus=")) {
      const code=location.hash.slice(8);
      history.replaceState(history.state,"",location.pathname);
      transfer.current ??= account({action:"saurusFinish",code});
    }
    if(partner && transfer.current) {
      void transfer.current.then(result=>{
        if(ignore) return;
        if(!result.pending) {location.replace("/partners/products");return}
        setLoginMessage("가입 신청이 접수됐습니다. 공급사가 승인하면 AI 사우루스로 다시 로그인해 주세요.");
        setEnroll("");
      }).catch(e=>{if(!ignore){setLoginMessage(message(e));setEnroll("")}});
      return ()=>{ignore=true};
    }
    if (partner && location.hash.startsWith("#enroll=")) {
      invite.current=location.hash.slice(8);
      history.replaceState(history.state,"",location.pathname);
    }
    if (partner && invite.current) {
      const code=invite.current;
      void Promise.resolve().then(()=>{if(!ignore)setEnroll(code)});
      return ()=>{ignore=true};
    }
    api<Catalog>(partner).then(result=>{
      if (ignore) return;
      setData(result);
      lastPoll.current=Date.now();
      if (partner && !guideHidden()) setGuide(true);
      setOpen(!partner && !result.items.length);
    }).catch(e=>{if (!ignore) {
      if (partner && e instanceof Error && e.message.includes("접근할 권한")) setEnroll("");
      else setFailure(message(e));
    }});
    return ()=>{ignore=true};
  },[partner]);
  useEffect(()=>{
    if (!partner || !data || busy || guide || detail || enroll!==null) return;
    let ignore=false;
    let pending=false;
    const interval=15*60*1000;
    const poll=async()=>{
      if (pending || document.visibilityState!=="visible" || Date.now()-lastPoll.current<interval) return;
      pending=true;
      lastPoll.current=Date.now();
      try {
        const next=await api<Catalog|{unchanged:true}>(true,{action:"changes",checked:data.checked,count:data.items.length});
        if (ignore || "unchanged" in next) return;
        const kept=keepChoices(data.items,next.items,chosen);
        const removed=Object.keys(chosen).length-Object.keys(kept).length;
        setData(next);
        setChosen(kept);
        setNotice("");
        setCopyText("");
        if (!Object.keys(kept).length) setOnly(false);
        setUpdateNote(removed ? "판매상태 또는 가격이 달라진 상품 "+removed+"개를 담은 목록에서 뺐습니다. 다시 확인해 주세요." : "");
      } catch(e) {
        if (!ignore && message(e).includes("접근할 권한")) {
          setData(null);
          setEnroll("");
        }
      } finally {pending=false}
    };
    void poll();
    const timer=setInterval(poll,60_000);
    document.addEventListener("visibilitychange",poll);
    window.addEventListener("focus",poll);
    return ()=>{
      ignore=true;
      if (pending) lastPoll.current=0;
      clearInterval(timer);
      document.removeEventListener("visibilitychange",poll);
      window.removeEventListener("focus",poll);
    };
  },[partner,data,busy,guide,detail,enroll,chosen]);
  function choose(value:Picked) {
    setUpdateNote("");
    setChosen(value);setCopyText("");setNotice("");
    if (!Object.keys(value).length) setOnly(false);
  }
  async function refresh() {
    const result=await api<Catalog>(partner);
    if (result.checked!==data?.checked) {choose({});setDetail(null)}
    setData(result);
  }
  if (partner && enroll!==null) return <Login invite={enroll} initialNotice={loginMessage}/>;
  if (!data) return <div className={s.root}><div className={s.empty} role="status">
    {failure || "상품을 불러오는 중입니다."}
    {failure && !partner && <a href="/login?force=1&next=/partner-catalog">운영자 로그인 ↗</a>}
  </div></div>;
  const docs=(model:string)=>data.proofs.filter(d=>d.model===model && d.visible);
  const count=Object.keys(chosen).length;
  const results=only ? data.items.filter(p=>chosen[p.model]) : filterCatalog(data,filter);
  const badPrice=!!filter.high && Number(filter.high)<Number(filter.low);
  function toggle(p:Product,choice:Choice) {
    const next={...chosen};
    if (chosen[p.model]?.code===choice.code && chosen[p.model].b===choice.b) delete next[p.model];
    else next[p.model]=choice;
    choose(next);
  }
  async function verify() {
    setBusy(true);setCopyText("");
    const rows=Object.entries(chosen).map(([model,choice])=>({model,...choice}));
    const codes:string[]=[],failed:string[]=[];
    try {
      for (let i=0;i<rows.length;i+=20) {
        setNotice("자사몰 · 도매꾹 · 도매매 판매상태 확인 중 · "+i+" / "+rows.length);
        const started=Date.now();
        const result=await api<{codes:string[];failed:string[]}>(partner,{action:"verify",checked:data?.checked,rows:rows.slice(i,i+20)});
        codes.push(...result.codes);
        failed.push(...result.failed);
        if (partner && i+20<rows.length) await new Promise(r=>setTimeout(r,Math.max(0,6200+started-Date.now())));
      }
      const warning = failed.length ? " · "+failed.length+"개 제외 ("+failed.slice(0,4).join(", ")+(failed.length>4?" 외":"")+") 가격·판매 여부를 확인해 주세요." : "";
      if (!codes.length) {setNotice("복사 가능한 번호가 없습니다."+warning);return}
      const text=codes.join("\n");
      try {
        await navigator.clipboard.writeText(text);
        setNotice("세 곳에서 판매가 확인된 상품번호 "+codes.length+"개를 복사했습니다."+warning);
      } catch {
        setCopyText(text);setNotice("확인된 번호를 선택해 직접 복사해 주세요."+warning);
      }
    } catch(e) {
      setNotice(message(e));
      if (message(e).includes("목록이 변경")) lastPoll.current=0;
    }
    finally { setBusy(false) }
  }
  return <div className={s.root}>
    <header className={s.header}>
      <div className={s.between}>
        <div className={s.brand}><span aria-hidden="true">↗</span>도소매사우루스{partner && <small>파트너 전용</small>}</div>
        {data.admin && <button onClick={()=>{setOpen(!open);setTarget("")}} aria-expanded={open}>{open?"관리 닫기":"상품 관리"}</button>}
        {partner && <div className={s.row}><small>{data.memberEmail}</small>
          <button className={s.textButton} onClick={async()=>{
            try {await account({action:"logout"});location.replace("/partners/products")}
            catch {setFailure("로그아웃 요청에 실패했습니다. 다시 시도해 주세요.")}
          }}>로그아웃</button></div>}
      </div>
      {failure && <p role="alert">{failure}</p>}
      <div className={s.between}>
        <div className={s.row}>
          <h1>도매매 상품 찾기</h1>
          <button type="button" className={s.guideLink} aria-haspopup="dialog" onClick={()=>setGuide(true)}>사용 방법</button>
        </div>
        {data.checked && <small>{stamp(data.checked)} 갱신</small>}
      </div>
    </header>
    {guide && <Guide close={()=>setGuide(false)}/>}
    {updateNote && <p role="status" className={s.notice}>{updateNote}</p>}
    {data.admin && <div id="catalog-admin" hidden={!open}>
      <Management key={target} initialModel={target} data={data} refresh={refresh}/>
    </div>}
    <Search value={filter} set={f=>{setFilter(f);setLimit(50);setOnly(false)}}/>
    <div className={s.tools}>
      <h3>{only?"담은 상품":"상품"} <span className={s.teal}>{results.length.toLocaleString("ko-KR")}</span>개</h3>
      {only ? <button className={s.textButton} onClick={()=>setOnly(false)}>전체 보기</button> :
        <select aria-label="정렬" value={filter.order} onChange={e=>setFilter({...filter,order:e.target.value})}>
          <option value="">추천순</option><option>낮은 가격순</option><option>높은 가격순</option>
        </select>}
      {!only && results.length>0 && <button className={s.add} disabled={busy || !results.some(p=>!chosen[p.model] && copyChoice(p))} onClick={()=>{
        const next={...chosen};
        let added=0;
        for (const p of results) {
          if (next[p.model]) continue;
          const choice=copyChoice(p);
          if (!choice) continue;
          next[p.model]=choice;
          if (++added===20) break;
        }
        choose(next);
      }}>+ 최대 20개 담기</button>}
    </div>
    {results.length ? <div className={s.list}>
      <div className={s.heading}><span/><span>모델번호 · 상품명</span><span>시즌 · 권장 등록시기</span><span>도매꾹 · 도매매</span><span>자사몰</span><span/></div>
      {results.slice(0,limit).map(p=>{
        const choice=chosen[p.model] ?? copyChoice(p);
        const variants=bestVariants(p.listings);
        const selected=variants.find(v=>v.variant.b===choice?.b)?.variant;
        const store=selected && retailFor(p,selected)?.variant;
        const discount=saving(selected && store ? {wholesale:selected.amount,retail:store.amount} : null);
        const retail=variants.flatMap(v=>retailFor(p,v.variant)?.variant.amount ?? []);
        const papers=docs(p.model);
        return <div className={s.product} key={p.model} data-picked={!!chosen[p.model]}>
          <input aria-label={p.model+(choice?" 담기":" 자사몰 미확인으로 담기 불가")} type="checkbox" disabled={busy || !choice}
            checked={!!chosen[p.model]} onChange={()=>choice && toggle(p,choice)}/>
          <button className={s.name} onClick={()=>setDetail(p)} disabled={busy}>
            <Photo product={p} partner={partner} key={p.image}/>
            <span className={s.identity}>
              <small>{p.model} · {p.options?"옵션 있음":"단품"}</small>
              <b>{p.title}</b>
              {papers.length>0 && <span>{[...new Set(papers.map(d=>d.kind))].join(" · ")} 서류 확인</span>}
            </span>
          </button>
          <div className={s.signal}>
            {(p.season || p.trend || p.observed) && <small>{[p.observed ? p.observed.season+" 강세" : p.season,p.trend].filter(Boolean).join(" · ")}</small>}
            {p.peak && <Recommend peak={p.peak}/>}
            {p.observed && <Recommend peak={p.observed.peak} observed={p.observed}/>}
          </div>
          <div className={s.amount}><small>도매가</small><b>{priceRange(variants.map(v=>v.variant.amount))}</b></div>
          <div className={s.amount}><small>자사몰</small>{choice && retail.length ? <b>{priceRange(retail)}</b> : <em>미확인 · 복사 불가</em>}
            {discount && <em className={discount.diff>0?s.teal:""}>{discount.label}</em>}</div>
          <button aria-label={p.model+" 상세 보기"} disabled={busy} className={s.more} onClick={()=>setDetail(p)}>›</button>
        </div>;
      })}
      {limit<results.length && <button className={s.load} onClick={()=>setLimit(limit+50)}>상품 더 보기 · {limit} / {results.length}</button>}
    </div> : <div className={s.empty}>
      {!data.items.length ? data.admin ? "전체 갱신을 시작하면 판매가 확인된 모델이 여기에 표시됩니다." : "판매 확인을 마친 상품이 없습니다. 공급사에 갱신을 요청해 주세요." :
        badPrice ? "최고 가격을 최저 가격 이상으로 입력해 주세요." : "조건에 맞는 상품이 없습니다. 검색 조건을 줄여 보세요."}
    </div>}
    {!!data.items.length && <p className={s.caption}>가격은 개당 기준이며 같은 옵션끼리 비교합니다. {data.items.some(p=>p.observed)
      ? "‘강세’는 주문 이력이 온전히 있는 계절끼리 비교한 결과입니다. ⓘ에서 비교 기간을 확인하세요."
      : "판매 이력이 부족하면 추천 시기를 표시하지 않습니다."}</p>}
    {count>0 && <aside className={s.cart}>
      {notice && <p role="status">{notice}</p>}
      {copyText && <textarea aria-label="확인된 상품번호" readOnly value={copyText} onFocus={e=>e.target.select()}/>}
      <div className={s.between}>
        <button className={s.textButton} onClick={()=>setOnly(!only)}>{only?"전체 보기":"담은 상품 "+count+"개 ›"}</button>
        <button disabled={busy} className={s.textButton} onClick={()=>choose({})}>비우기</button>
        <button className={s.primary} disabled={busy} onClick={verify}>{busy?"확인 중…":"판매상태 확인 후 번호 복사"}</button>
      </div>
    </aside>}
    {detail && <Details product={detail} docs={docs(detail.model)} partner={partner} chosen={chosen[detail.model]}
      close={()=>setDetail(null)} select={code=>{toggle(detail,code);setDetail(null)}}
      manage={()=>{setTarget(detail.model);setOpen(true);setDetail(null);requestAnimationFrame(()=>document.getElementById("catalog-admin")?.scrollIntoView())}}/>}
  </div>;
}
