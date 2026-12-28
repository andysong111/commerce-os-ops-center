import { useRef, useState, type FormEvent } from "react";
import { documentKinds, type Catalog, type Progress } from "@/lib/partnerCatalog";
import { api, download, message, stamp } from "./client";
import s from "./catalog.module.css";

export function Management({data,initialModel,refresh}:{data:Catalog; initialModel:string; refresh:()=>Promise<void>}) {
  const admin=data.admin!;
  const [model,setModel]=useState(initialModel);
  const [busy,setBusy]=useState(false);
  const [state,setState]=useState(admin.progress);
  const [notice,setNotice]=useState("");
  const [invite,setInvite]=useState("");
  const stop=useRef(false);
  const target=admin.models.find(p=>p.model===model);
  const access=!!admin.expires;
  async function run(task:()=>Promise<string>) {
    if (busy) return;
    setNotice("");setBusy(true);
    try {
      const result=await task();
      await refresh();
      setNotice(result);
    } catch(e) { setNotice(message(e)) }
    finally { setBusy(false) }
  }
  async function sync(restart:boolean) {
    if (restart && state?.running && !confirm("진행 중인 확인을 버리고 처음부터 갱신할까요?")) return;
    stop.current=false;
    await run(async()=>{
      let action=restart?"start":"next";
      do {
        const progress = await api<Progress>(false,{action});
        setState(progress);
        if (!progress.running) return "전체 확인을 마치고 목록을 교체했습니다.";
        if (action==="start") await refresh();
        action="next";
      } while (!stop.current);
      return "현재 단계까지 저장했습니다. 이어서 갱신할 수 있습니다.";
    });
  }
  function upload(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form=e.currentTarget, body=new FormData(form);
    return run(async()=>{
      await api(false,body);
      form.reset();
      setModel(model);
      return body.has("visible") ? "파트너에게 공개했습니다." : "비공개로 저장했습니다.";
    });
  }
  return <section className={s.admin} aria-label="상품 관리">
    <div className={s.between}>
      <div>
        <h3>전체 상품 갱신</h3>
        <small>상품마스터 · 최근 12개월 주문 · 샵플링 · 판매 페이지</small>
      </div>
      <div className={s.row}>
        {busy && state?.running ? <button type="button" onClick={()=>{stop.current=true;setNotice("현재 조회가 끝나면 멈춥니다.")}}>일시 정지</button> :
          <>{state?.running && <button onClick={()=>sync(true)} disabled={busy}>처음부터</button>}
          <button className={s.primary} disabled={busy} onClick={()=>sync(!state?.running)}>{state?.running?"이어서 갱신":"전체 갱신"}</button></>}
      </div>
    </div>
    <label><input type="checkbox" disabled={busy} checked={!!admin.automatic}
      onChange={e=>{
        const enabled=e.target.checked;
        void run(async()=>{
          await api(false,{action:"automatic",enabled});
          return enabled ? "커머스OS에서 매일 갱신합니다. 창을 닫아도 됩니다." : "다음 자동 갱신부터 중지됩니다.";
        });
      }}/> 하루 한 번 자동 갱신</label>
    <small>판매 확인 후 36시간이 지나면 목록에서 숨깁니다. 자동 갱신은 기존 커머스OS 예약 작업을 사용합니다.</small>
    {state?.running && <div role="status">
      <progress max={state.total||1} value={state.done}/> {state.step} · {state.done} / {state.total}
      <small>창을 닫아도 이전 목록이 유지됩니다. 다음에 이어서 진행하세요.</small>
    </div>}
    {!!admin.counts.master && <p>지난 갱신에서 원장 {admin.counts.master}개 모델 중 {admin.counts.accepted}개 모델을 확인했습니다.
      {" "}B코드 중복·오류 {admin.counts.ambiguous}건 · 상품 연결 보류 {admin.counts.unmatched}건 · 판매처 확인 제외 {admin.counts.excluded}건</p>}
    {!!admin.missing.length && <p>주문 이력 미확인 월 {admin.missing.join(", ")} · 부족한 기간은 추천 계산에서 제외합니다.</p>}
    {notice && <div className={s.notice} role="status">{notice}</div>}
    <div className={s.columns}>
      <div>
        <h3>인증서류 등록</h3>
        <form onSubmit={upload}>
          <label className={s.field}>모델번호
            <input required name="model" autoComplete="off" list="master-models" value={model}
              onChange={e=>setModel(e.target.value.toUpperCase().trim())} placeholder="모델번호 입력 또는 선택"/>
            <datalist id="master-models">{admin.models.map(m=><option key={m.model} value={m.model}>{m.title}</option>)}</datalist>
          </label>
          <small>{target?.title || (!admin.models.length ? "전체 갱신을 시작하면 모델을 불러옵니다." : "상품 상세에서도 모델을 선택할 수 있습니다.")}</small>
          <div className={s.row}>
            <select name="kind" aria-label="서류 종류">{documentKinds.map(k=><option key={k}>{k}</option>)}</select>
            <input name="number" aria-label="인증번호" placeholder="인증번호" maxLength={120}/>
          </div>
          <input type="file" name="file" aria-label="인증서류" accept="application/pdf,image/png,image/jpeg,image/webp"/>
          <small>PDF · JPG · PNG · WebP 최대 2MB. 원가와 개인정보를 가린 파일을 올려 주세요.</small>
          <div className={s.between}>
            <label><input name="visible" type="checkbox"/> 파트너에게 공개</label>
            <button type="submit" disabled={busy||!target} className={s.primary}>저장</button>
          </div>
        </form>
        {data.proofs.filter(d=>!model || model===d.model).map(d=><div className={s.docRow} key={d.id}>
          <b>{d.model} · {d.kind} {d.number}</b>
          <small>{d.visible?"공개":"비공개"}</small>
          {d.file && <button className={s.textButton} disabled={busy} onClick={()=>download(false,d).catch(e=>setNotice(message(e)))}>받기</button>}
          <button disabled={busy} onClick={()=>run(async()=>{await api(false,{action:"visibility",id:d.id,visible:!d.visible});return "공개 설정을 변경했습니다."})}>{d.visible?"숨기기":"공개"}</button>
          <button disabled={busy} onClick={()=>{if(confirm("이 인증서류와 번호를 삭제할까요?")) void run(async()=>{await api(false,{action:"remove",id:d.id});return "삭제했습니다."})}}>삭제</button>
        </div>)}
      </div>
      <div>
        <h3>파트너 전용 링크</h3>
        <p>링크를 가진 사람은 판매 상품과 공개한 서류를 30일간 볼 수 있습니다. 새 링크를 만들면 이전 링크는 만료됩니다.</p>
        {!admin.sharing && <p>커머스OS의 임시 로그인 생략 설정이 켜져 있어 공유가 잠겨 있습니다.</p>}
        {access && <small>{stamp(admin.expires!)}까지 사용 가능</small>}
        <div className={s.row}>
          <button type="button" disabled={busy||!admin.sharing} onClick={()=>{
            if (access && !confirm("이전 링크를 만료시키고 새로 만들까요?")) return;
            void run(async()=>{
              const {key}=await api<{key:string}>(false,{action:"invite"});
              setInvite(location.origin+"/partners/products#"+key);
              return "링크는 이 화면에서만 복사할 수 있습니다.";
            });
          }}>{access?"링크 재발급":"링크 만들기"}</button>
          {access && <button disabled={busy} onClick={()=>run(async()=>{
            await api(false,{action:"revoke"});setInvite("");return "파트너 접근을 해제했습니다.";
          })}>접근 해제</button>}
        </div>
        {invite && <div className={s.row}>
          <input aria-label="파트너 전용 링크" readOnly value={invite} onFocus={e=>e.target.select()}/>
          <button disabled={busy} onClick={()=>navigator.clipboard.writeText(invite).then(()=>setNotice("링크를 복사했습니다.")).catch(()=>setNotice("링크를 선택해 복사해 주세요."))}>링크 복사</button>
        </div>}
      </div>
    </div>
  </section>;
}
