import { useEffect, useState, type FormEvent } from "react";
import { partnerUrl } from "@/lib/partnerSite";
import { api, account, message } from "./client";
import s from "./catalog.module.css";

type Member = { id:string; email:string; saurus:boolean; state:"승인 대기"|"사용 중"|"중지"|"초대 중"|"초대 만료" };
type List={rows:Member[];more:boolean};
export function Login({invite,initialNotice=""}:{invite:string;initialNotice?:string}) {
  const [busy,setBusy]=useState(false);
  const [signup,setSignup]=useState(false);
  const [notice,setNotice]=useState(initialNotice);
  const [requested,setRequested]=useState(false);
  function switchTab(next:boolean) {
    setSignup(next);setNotice("");setRequested(false);
  }
  async function connect() {
    if(busy) return;
    setBusy(true);setNotice("");
    try {
      const result=await account({action:"saurusStart",signup});
      const target=new URL(result.target??"");
      if(target.origin!=="https://ai-saurus.com" || target.pathname!=="/kr/partner-signin") throw Error("연결 주소를 확인해 주세요.");
      location.assign(target.href);
    } catch(e){setNotice(message(e));setBusy(false)}
  }
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const body=new FormData(e.currentTarget);
    if (invite && body.get("password")!==body.get("confirm")) {setNotice("비밀번호가 일치하지 않습니다.");return}
    setNotice("");setBusy(true);
    try {
      if(signup){
        await account({action:"requestSignup",email:body.get("email")});
        setRequested(true);setBusy(false);return;
      }
      await account({action:invite?"activate":"login",invite,email:body.get("email"),password:body.get("password")});
      location.replace("/partners/products");
    } catch(e) {setNotice(message(e));setBusy(false)}
  }
  return <main className={s.root}>
    <div className={s.login}>
      <div className={s.brand}><span aria-hidden="true">↗</span>도소매사우루스 <small>파트너 전용</small></div>
      <h1>{invite?"비밀번호 설정":"도매매 상품 찾기"}</h1>
      {invite?<p>초대받은 이메일로 비밀번호를 설정하면 바로 시작할 수 있어요.</p>:
        <div className={s.loginTabs} role="group" aria-label="계정 선택">
          <button type="button" disabled={busy} aria-pressed={!signup} onClick={()=>switchTab(false)}>로그인</button>
          <button type="button" disabled={busy} aria-pressed={signup} onClick={()=>switchTab(true)}>회원가입</button>
        </div>}
      {notice && <p className={s.notice} role="alert">{notice}</p>}
      {requested ? <div className={s.signupDone} role="status">
        <b>가입 신청을 접수했습니다.</b><p>처음 신청한 이메일은 공급사가 확인한 뒤 초대 링크를 전달해 드려요. 기존 회원은 바로 로그인해 주세요.</p>
        <button onClick={()=>switchTab(false)}>로그인으로 돌아가기</button>
      </div> : <>
        {!invite && <>
          <button className={s.primary+" "+s.saurus} type="button" disabled={busy} onClick={connect}>
            {signup?"AI 사우루스로 회원가입":"AI 사우루스로 로그인"} <span aria-hidden="true">↗</span>
          </button>
          <small className={s.hint}>{signup?"가입 후 공급사가 한 번 승인하면 상품을 볼 수 있어요.":"기존 AI 사우루스 계정을 그대로 사용할 수 있어요."}</small>
          <div className={s.or}>또는 이메일로 {signup?"가입 신청":"로그인"}</div>
        </>}
        <form key={signup?"join":"enter"} onSubmit={submit}>
          <label className={s.field}>이메일<input name="email" required type="email" autoComplete={signup?"email":"username"} maxLength={254}/></label>
          {!signup && <label className={s.field}>비밀번호<input name="password" required type="password" minLength={invite?15:1}
            maxLength={128} placeholder={invite?"15자 이상":undefined} autoComplete={invite?"new-password":"current-password"}/></label>}
          {invite && <label className={s.field}>비밀번호 확인<input name="confirm" type="password" required autoComplete="new-password" maxLength={128}/></label>}
          <button type="submit" className={invite?s.primary:s.emailAction} disabled={busy}>{busy?"확인 중…":invite?"설정하고 시작하기":signup?"이메일로 가입 신청":"이메일로 로그인"}</button>
        </form>
        <small>{invite?"초대 링크는 72시간 동안 한 번만 사용할 수 있어요.":signup?"공급사 확인 후 전달받은 초대 링크에서 비밀번호를 설정하세요.":"초대 링크로 설정한 이메일과 비밀번호로 로그인할 수 있어요."}</small>
      </>}
    </div>
  </main>;
}
export function Members() {
  const [email,setEmail]=useState("");
  const [page,setPage]=useState({email:"",offset:0});
  const [list,setList]=useState<List>({rows:[],more:false});
  const [invite,setInvite]=useState({email:"",url:""});
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    let ignore=false;
    api<List>(false,{action:"members",...page}).then(r=>{if(!ignore)setList(r)})
      .catch(e=>{if(!ignore)setNotice(message(e))});
    return ()=>{ignore=true};
  },[page]);
  async function change(action:string,member?:Member) {
    if(busy) return;
    const address=member?.email||email.trim().toLowerCase();
    if (member?.state==="승인 대기" && action==="memberApprove" && !confirm(address+" 회원에게 상품과 공개 서류 열람을 허용할까요?")) return;
    if (member && member.state!=="승인 대기" && !confirm(address+(action==="memberDisable"?" 계정의 접근을 중지할까요?":" 계정을 재초대할까요?")+
      " 기존 로그인과 비밀번호가 해제됩니다.")) return;
    setBusy(true);setNotice("");setInvite({email:"",url:""});
    try {
      const r=await api<{url:string|null}>(false,{action,id:member?.id,email:address});
      if(r.url) setInvite({email:address,url:r.url});
      else setNotice(action==="memberApprove"?"승인했습니다. AI 사우루스로 로그인할 수 있어요.":"접근을 중지했습니다.");
      setEmail(address);setPage({email:address,offset:0});
    } catch(e){setNotice(message(e))}
    finally {setBusy(false)}
  }
  return <div className={s.members}>
    <h3>파트너 계정 관리</h3>
    <p>AI 사우루스 회원은 승인하면 됩니다. 이메일 가입 신청자는 초대 링크를 만들어 본인에게 직접 전달하세요.</p>
    <form className={s.row} onSubmit={e=>{e.preventDefault();void change("memberInvite")}}>
      <input type="email" value={email} required maxLength={254} aria-label="파트너 이메일" placeholder="이메일 입력"
        onChange={e=>setEmail(e.target.value)}/>
      <button type="button" disabled={busy} onClick={()=>setPage({email:email.trim(),offset:0})}>조회</button>
      <button type="submit" disabled={busy} className={s.primary}>초대</button>
    </form>
    {invite.url && <div className={s.notice}>
      <b>{invite.email}</b>
      <small>72시간 동안 한 번 사용 · 이 화면에서만 복사 가능</small>
      <div className={s.row}><input aria-label="개인 초대 링크" readOnly value={invite.url} onFocus={e=>e.target.select()}/>
        <button type="button" onClick={async()=>{try {await navigator.clipboard.writeText(invite.url);setNotice("초대 링크를 복사했습니다.")}
          catch {setNotice("링크를 선택해 직접 복사해 주세요.")}}}>링크 복사</button></div>
    </div>}
    {notice && <p role="status">{notice}</p>}
    <div className={s.between}><b>계정 목록</b>
      <button className={s.textButton} onClick={()=>{setPage({email:"",offset:0});setEmail("")}}>전체 보기</button></div>
    {!list.rows.length && <small>등록된 계정이 없습니다.</small>}
    {list.rows.map(m=><div className={s.docRow} key={m.id}>
      <span>{m.email}<small>{m.saurus?"AI 사우루스 · ":""}{m.state}</small></span>
      {m.state==="승인 대기" && m.saurus?
        <button className={s.primary} disabled={busy} onClick={()=>change("memberApprove",m)}>승인</button>:
        <button disabled={busy} onClick={()=>change("memberReset",m)}>{m.state==="승인 대기"?"초대 링크 만들기":"재초대"}</button>}
      {m.state!=="중지" && <button disabled={busy} onClick={()=>change("memberDisable",m)}>중지</button>}
    </div>)}
    <div className={s.row}>
      {page.offset>0 && <button onClick={()=>setPage({...page,offset:page.offset-20})}>이전</button>}
      {list.more && <button onClick={()=>setPage({...page,offset:page.offset+20})}>다음</button>}
    </div>
    <a href={partnerUrl} rel="noopener noreferrer" target="_blank" className={s.teal}>파트너 로그인 화면 ↗</a>
  </div>;
}
