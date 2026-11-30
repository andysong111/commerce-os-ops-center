"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

export function InboundVoucherEntry({
  draftId,
  hash,
  posted,
}: {
  draftId: string;
  hash: string;
  posted: boolean;
}) {
  const router = useRouter();
  const [jobId,setJobId] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!jobId || hash) return;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const until = Date.now() + 10 * 60_000;
    async function poll() {
      try {
        const result = await fetch("/api/mobile-work-center",{cache:"no-store",signal:controller.signal});
        const data = await result.json();
        const job = data.jobs?.find((entry:{id:string}) => entry.id === jobId);
        if (job && job.status !== "running" && job.status !== "queued") {
          setNotice("업무 PC의 대조가 끝났습니다. 원가 준비 결과를 확인하세요.");
          setJobId(""); router.refresh(); return;
        }
      } catch { if (controller.signal.aborted) return; }
      if (Date.now() >= until) { setJobId("");setNotice("업무센터 5-5에서 진행 상황을 확인하세요.");router.refresh();return; }
      if (!controller.signal.aborted) timer = setTimeout(poll, 7000);
    }
    timer = setTimeout(poll, 4000);
    return () => {controller.abort();clearTimeout(timer);};
  }, [jobId,hash,router]);
  async function prepare() {
    setBusy(true);
    try {
      const id = crypto.randomUUID();
      const result = await fetch("/api/mobile-work-center", {method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({type:"enqueue",command:{id,issuedAt:Date.now(),actionId:"1688-payment-review",execute:true,confirmed:true,draftId}})});
      const data = await result.json();
      if (!result.ok || !data.ok) throw new Error(result.status===401 || result.status===403 ? "운영자 로그인이 필요합니다." : "업무 PC 연결과 진행 중인 업무를 확인하세요.");
      setJobId(id);setNotice("업무 PC에서 5-5 결제 대조와 발주 원가 확인을 시작합니다.");
    } catch (error) {setNotice(error instanceof Error ? error.message : "업무 PC 연결을 확인하세요.");}
    finally {setBusy(false);}
  }
  async function submit(action: "stage" | "post", file?: File) {
    if (busy) return;
    setBusy(true);
    try {
      const schedule = file
        ? JSON.parse((await file.text()).replace(/^\uFEFF/, ""))
        : undefined;
      const response = await fetch("/api/china-order-manager/inbound-voucher", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, draftId, hash, schedule }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok)
        throw new Error(
          [result.message, result.code].filter(Boolean).join(" · "),
        );
      setNotice(
        action === "stage"
          ? "원가 대조 완료 · 실입고 " +
              result.quantity.toLocaleString("ko-KR") +
              "개"
          : result.verified
            ? "입고 전표와 상품 원가 반영을 확인했습니다."
            : "전표가 저장되었습니다. 상품 원가 반영을 다시 확인해 주세요.",
      );
      router.refresh();
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "원가 자료와 전표 상태를 확인해 주세요.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 space-y-2 text-sm">
      {!hash && (
        <p>
          <button type="button" disabled={busy || !!jobId} onClick={()=>void prepare()}
            className="rounded bg-cyan-200 px-3 py-2 font-semibold text-slate-950 disabled:opacity-60">
            {jobId ? "업무 PC에서 원가 확인 중…" : "발주 원가 불러오기"}
          </button>{" "}
          <a
            className="underline"
            href={
              "http://127.0.0.1:43121/?workspace=purchase&draftId=" +
              encodeURIComponent(draftId)
            }
            target="_blank"
            rel="noreferrer"
          >
            업무센터 5-5 열기
          </a>
        </p>
      )}
      {!hash && (
        <details>
          <summary>원가 파일 직접 선택</summary>
          <label className="block">
            발주 원가 자료 불러오기
            <input
              aria-label="발주 원가 자료"
              type="file"
              accept=".json"
              disabled={busy}
              className="block max-w-full text-xs"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void submit("stage", file);
              }}
            />
          </label>
        </details>
      )}
      {hash && (
        <button
          type="button"
          disabled={busy}
          className="rounded bg-cyan-200 px-3 py-2 font-semibold text-slate-950 disabled:opacity-60"
          onClick={() => void submit("post")}
        >
          {busy
            ? "확인 중…"
            : posted
              ? "입고 전표 반영 확인"
              : "실입고 전표 확정"}
        </button>
      )}
      {notice && (
        <p role="status">
          {notice}{" "}
          {notice.includes("로그인") && (
            <a
              className="underline"
              href={
                "/login?force=1&next=" +
                encodeURIComponent("/china-order-manager?run=" + draftId)
              }
            >
              운영자 로그인
            </a>
          )}
        </p>
      )}
    </div>
  );
}
