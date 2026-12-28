import { useEffect, useRef, useState } from "react";
import { guideHidden, saveGuideChoice } from "@/lib/partnerCatalog";
import s from "./catalog.module.css";

export function Guide({close}:{close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [hide,setHide]=useState(()=>guideHidden());
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  function finish() {
    if (hide && !saveGuideChoice(true)) {
      setFailed(true);
      setHide(false);
      return;
    }
    if (!hide) saveGuideChoice(false);
    close();
  }
  return <dialog ref={dialog} className={s.modal+" "+s.guide} aria-labelledby="catalog-guide-title"
    onCancel={e=>{e.preventDefault();finish()}} onClick={e=>{if (e.target===dialog.current) finish()}}>
    <section>
      <div className={s.between}>
        <h2 id="catalog-guide-title">도매매 상품 찾기 사용법</h2>
        <button type="button" aria-label="사용법 닫기" className={s.close} onClick={finish}>×</button>
      </div>
      <ol>
        <li><div><strong>상품 찾기</strong><p>상품명이나 모델번호로 검색하세요. 시즌·가격·옵션으로도 찾을 수 있어요.</p></div></li>
        <li><div><strong>상품 담기</strong><p>상품을 눌러 옵션과 가격을 확인한 뒤 담으세요. 여러 상품은 목록에서 바로 체크하세요.</p></div></li>
        <li><div><strong>상품번호 복사하기</strong><p>‘판매상태 확인 후 번호 복사’를 누르세요. 도매꾹과 도매매에서 판매 중인 상품의 공통 번호가 복사돼요. 자사몰 가격이 미확인이어도 복사할 수 있어요.</p></div></li>
      </ol>
      {failed && <small role="alert">이 브라우저에서 설정을 저장할 수 없어요. 안내를 다시 닫아 주세요.</small>}
      <div className={s.between}>
        <label><input type="checkbox" checked={hide} onChange={e=>setHide(e.target.checked)}/>7일간 보지 않기</label>
        <button type="button" className={s.primary} onClick={finish}>확인</button>
      </div>
    </section>
  </dialog>;
}
