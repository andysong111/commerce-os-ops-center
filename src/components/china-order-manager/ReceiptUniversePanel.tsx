"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { readReceiptUniverse } from "@/lib/receiptUniverseStore";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "@/lib/productGroupMarketRegistry";
import { INTERNAL_PRICE_GROUP_MALLS } from "@/lib/internalChinaPriceGroupPolicy";
import { ReceiptCorrectionPanel } from "./ReceiptCorrectionPanel";
import { ReceiptRemainingPanel } from "./ReceiptRemainingPanel";

const marketNames=new Map(Object.values(INTERNAL_PRICE_GROUP_MALLS).flat().map(m=>[m.mallKey,m.mallName]));
for(const m of PRODUCT_GROUP_MARKET_REGISTRY)marketNames.set(m.mallKey,m.marketName);
const marketName=(key:string)=>marketNames.get(key)??key;

type Progress = Awaited<ReturnType<typeof readReceiptUniverse>>;
export function ReceiptUniversePanel({
  draftId,
  month,
  onChecked,
}: {
  draftId: string;
  month: string;
  onChecked: (v: { scope: string; id: string } | null) => void;
}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [login, setLogin] = useState("");
  const [filter, setFilter] = useState("");
  const [marketLimit,setMarketLimit]=useState(50);
  const active = useRef<AbortController | null>(null);
  const sessionKey = "receipt-universe:" + draftId + ":" + month;
  const resumeInspection = useEffectEvent(() => { void inspect(); });
  useEffect(() => {
    if (localStorage.getItem(sessionKey)) resumeInspection();
  }, [sessionKey]);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  async function inspect() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setWorking(true);
    setMarketLimit(50);
    setError("");
    setLogin("");
    onChecked(null);
    try {
      const attempt = localStorage.getItem(sessionKey) || crypto.randomUUID();
      localStorage.setItem(sessionKey, attempt);
      while (!controller.signal.aborted) {
        const response = await fetch(
          "/api/china-order-manager/receipt-universe",
          {
            method: "POST",
            cache: "no-store",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ draftId, month, attempt }),
            signal: controller.signal,
          },
        );
        if (response.status === 403) {
          const next = location.pathname + location.search + "#monthly-price";
          setLogin("/login?force=1&next=" + encodeURIComponent(next));
        }
        if (!response.ok)
          throw Error(
            (await response.json().catch(() => null))?.message ||
              "조회 구간을 다시 확인하세요.",
          );
        const result: Progress = await response.json();
        if (controller.signal.aborted) return;
        setProgress(result);
        if (result.report) {
          if (localStorage.getItem(sessionKey) === attempt)
            localStorage.removeItem(sessionKey);
          if (result.clearanceId)
            onChecked({ scope: result.scope, id: result.clearanceId });
          return true;
        }
      }
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "조회 실패");
    } finally {
      if (active.current === controller) {
        active.current = null;
        setWorking(false);
      }
    }
  }
  const report = progress?.report;
  const marketRows=(report?.storefronts??[]).filter(r=>[marketName(r.mall),r.mall,r.key,r.account,r.code,r.reason].some(v=>v?.includes(filter)));
  const visible = (report?.issues ?? []).filter((r) =>
    [r.barcode, r.goodsKey, r.optionId, r.reason].some((v) =>
      v.includes(filter),
    ),
  );
  return (
    <section
      aria-label="실입고 전수 대조"
      className="space-y-2 rounded-md border border-cyan-700 p-3"
    >
      <button
        type="button"
        disabled={working}
        onClick={() => void inspect()}
        className="rounded-md bg-cyan-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-50"
      >
        {working
          ? "샵플링 등록일 전체 조회 중…"
          : "실입고 전체 대조 테스트 (송신 없음)"}
      </button>
      <p role="status">
        {progress
          ? "등록일 " +
            progress.start +
            " ~ " +
            progress.end +
            " · " +
            progress.completed +
            "/" +
            progress.total +
            "구간 · 조회 " +
            progress.scannedGoods +
            "상품 · 상품코드·마켓 직접 대조 " +
            progress.exactChecked +
            "/" +
            progress.exactTotal+" · 전체 마켓 조회·보류 분류 "+(progress.marketChecked??0)+"/"+(progress.marketTotal??0)
          : "기존 차시는 아래에서 저장 기록을 보세요. 새 입고나 상품 등록·재연결 후에는 전체 대조를 실행하세요."}
      </p>
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
      {login && <a href={login} className="underline">운영 계정으로 로그인하고 대조 이어가기</a>}
      {report && (
        <>
          <p>
            입고 B코드 {report.codes}개 · 관련 상품 {report.products}개 · 마켓{" "}
            {report.markets}곳 · 계정 연동 {report.links}건
          </p>
          <p>
            {report.issues.length
              ? "연결·송신 확인 필요"
              : "상품 연결 대조 종료"}{" "}
            · 실제 마켓 반영은 별도 확인
          </p>
          <details open><summary>마켓 계정별 실제 반영 대조</summary>
            <div className="max-h-64 overflow-auto"><table className="w-full text-left"><caption>실제 판매 페이지에서 조회한 연동 건수</caption><thead><tr>
              {["마켓·계정","대상","판매상태","표시가","옵션 상세","전부 미확인"].map(c=><th key={c} scope="col">{c}</th>)}
            </tr></thead><tbody>{(report.marketAccounts??[]).map(a=><tr key={a.mall+"|"+a.account}>
              <th scope="row">{marketName(a.mall)} · {a.account}</th><td>{a.total}</td><td>{a.sale}</td><td>{a.price}</td><td>{a.options}</td><td>{a.unknown}</td>
            </tr>)}</tbody></table></div>
          </details>
          <details><summary>마켓 상품별 조회 결과 {marketRows.length}건</summary>
            <div className="max-h-60 overflow-auto">{marketRows.slice(0,marketLimit).map(r=><div key={r.id} className="mb-2">
              <p>{marketName(r.mall)} · {r.account} · 샵플링 {r.key} · 마켓 {r.code||"번호 미확인"}</p>
              <p>{r.onSale===undefined?"판매상태 미확인":r.onSale?"구매 가능":"구매 불가"} · {r.base===undefined?"가격 미확인":r.base.toLocaleString()+"원"} · {r.options===undefined?"옵션 미확인":r.options.length?r.options.map(o=>o.name+" "+(o.available?"구매 가능":"구매 불가")+" / 추가금 "+o.surcharge.toLocaleString()+"원").join(", "):"마켓 선택 옵션 없음"}</p>
              <p>{r.reason}</p>
            </div>)}</div>
            {marketRows.length>marketLimit && <button type="button" onClick={()=>setMarketLimit(n=>n+50)}>다음 50건 보기</button>}
          </details>
          <details>
            <summary>
              샵플링 원장 판매상태 확인 {report.stateIssues.length}건
            </summary>
            <div className="max-h-56 overflow-auto">
              {report.stateIssues
                .filter((r) =>
                  [r.goodsKey, r.barcode, r.reason].some((v) =>
                    v.includes(filter),
                  ),
                )
                .map((r, i) => (
                  <p key={i}>
                    {r.barcode} · {r.goodsKey} / {r.optionId} · {r.reason}
                  </p>
                ))}
            </div>
          </details>
          <input
            aria-label="B코드·샵플링 상품번호·사유 검색"
            className="my-2 w-full rounded bg-slate-950 p-2"
            value={filter}
            onChange={(e) => {setFilter(e.target.value);setMarketLimit(50)}}
            placeholder="B코드·상품번호·마켓 계정·사유 검색"
          />
          {report.issues.length > 0 && (
            <details>
              <summary>상품코드별 확인 내용 {report.issues.length}건</summary>
              <p>{visible.length}건</p>
              <div className="max-h-56 overflow-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>B코드</th>
                      <th>상품 / 옵션</th>
                      <th>확인 내용</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((r, i) => (
                      <tr key={i}>
                        <td>{r.barcode}</td>
                        <td>
                          {r.goodsKey} / {r.optionId}
                        </td>
                        <td>{r.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          <details>
            <summary>
              계정별 송신 증빙 확인 필요 {report.linkIssues.length}건
            </summary>
            <p>
              기존 수동 작업표와 외부 정정은 원본 영수증을 별도로 대조하세요.
            </p>
            <div className="max-h-56 overflow-auto">
              {report.linkIssues
                .filter((r) =>
                  [r.key, r.mall, r.account, r.code, r.reason, r.stage].some(
                    (v) => v.includes(filter),
                  ),
                )
                .slice(0, 100)
                .map((r, i) => (
                  <p key={i}>
                    {r.key} · {r.account} · {r.code} · {r.stage} · {r.reason}
                  </p>
                ))}
            </div>
            <p>검색 결과 중 앞의 100건을 표시합니다.</p>
          </details>
        </>
      )}
      <ReceiptRemainingPanel key={"remaining:"+sessionKey} draftId={draftId} month={month} refreshing={working}
        refreshAudit={inspect} completed={progress?.report?.checkedAt}/>
      <ReceiptCorrectionPanel key={sessionKey} draftId={draftId} month={month}/>
    </section>
  );
}
