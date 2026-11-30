"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

type Props = { draftId: string; evidenceHash: string; snapshotHash: string; quantity: number; disposed: number; quantityDifferences: number };
export function PhysicalReceiptConfirm(props: Props) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const router = useRouter();
  async function confirm() {
    setBusy(true);
    try {
      const response = await fetch("/api/china-order-manager/physical-receipt", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(props),
      });
      const result = await response.json();
      if (!response.ok || !result.ok || result.quantity !== props.quantity || result.snapshotHash !== props.snapshotHash)
        throw new Error(result.message || "저장 결과를 확인해 주세요.");
      setNotice("실입고 수량을 확정했습니다.");
      router.refresh();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "저장 결과를 확인해 주세요.");
    } finally { setBusy(false); }
  }
  return <div className="mt-3 text-xs">
    <p>온돌패스 실입고 {props.quantity.toLocaleString("ko-KR")}개 · 폐기 {props.disposed}행 · 주문과 수량 차이 {props.quantityDifferences}행</p>
    <button type="button" disabled={busy} onClick={() => void confirm()} className="mt-2 rounded-md bg-amber-300 px-3 py-2 font-bold text-slate-950 disabled:opacity-60">
      {busy ? "저장 중…" : "실입고 수량 확정"}
    </button>
    <p className="mt-1 text-slate-300">원가 반영과 마켓 판매중 전송은 이후에 진행합니다.</p>
    {notice && <p role="status">{notice}</p>}
  </div>;
}
