"use client";

import { useRef, useState, type FormEvent } from "react";
import { ManualProductIntakeForm } from "@/components/sourcing-center/ManualProductIntakeForm";
import type { ManualSourceLine } from "@/lib/manualRunSourcingCore";
import { MANUAL_SOURCING_DRAFT_COMMITTED_EVENT } from "@/lib/manualSourcingDraftStorage";

type Preview = { lines: ManualSourceLine[]; decision: string; selection: string };

export function ManualRunSourcingPanel({ draftId }: { draftId: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const intakeId = "manual-sourcing-" + draftId;
  const formId = "manual-run-sourcing-selection";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const intake = document.getElementById(intakeId);
    if (intake?.getAttribute("aria-busy") === "true" || Number(intake?.dataset.unsavedProductCount) > 0) {
      setNotice("입력 중인 신규상품을 먼저 후보로 저장하세요.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const choices = form
      .getAll("source")
      .map((id) => ({ conceptId: String(id), storageSize: form.get("storage." + id) }));
    if (!choices.length) {
      setPreview(null);
      setNotice("1688 상품과 옵션을 입력한 뒤 후보로 저장하세요.");
      return;
    }
    const selection = JSON.stringify(choices);
    const confirm = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "confirm";
    if (confirm && preview?.selection !== selection) {
      setPreview(null);
      setNotice("후보가 바뀌었습니다. 선택한 옵션을 다시 확인하세요.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/china-order-manager/drafts/${encodeURIComponent(draftId)}/sourcing`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            action: confirm ? "confirm" : "preview",
            choices,
            decision: confirm ? preview?.decision : null,
          }),
        },
      );
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.message || "예약을 확인하지 못했습니다.");
      if (confirm && result.committed === true) {
        window.dispatchEvent(new Event(MANUAL_SOURCING_DRAFT_COMMITTED_EVENT));
        window.location.reload();
        return;
      }
      setPreview({ lines: result.lines, decision: result.decision, selection });
    } catch (error) {
      setPreview(null);
      setNotice(error instanceof Error ? error.message : "소싱 자료를 다시 확인하세요.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <details className="rounded-2xl border border-emerald-200 bg-white p-5">
      <summary className="cursor-pointer font-black text-emerald-900">1688 신규상품 추가</summary>
      <fieldset disabled={busy} className="mt-4">
        <ManualProductIntakeForm
          embedded
          stagedHint="선택 옵션·예상 수량 확인을 누른 뒤 이번 차시에 추가할 상품을 확정하세요."
          formId={intakeId}
          calculationFormId={formId}
        />
      </fieldset>
      <form id={formId} onSubmit={submit} className="mt-4 space-y-3">
        <button
          type="submit"
          value="preview"
          disabled={busy}
          className="rounded-lg border px-4 py-2 font-bold"
        >
          선택 옵션·예상 수량 확인
        </button>
        {preview && (
          <div className="space-y-3 rounded-xl bg-emerald-50 p-4">
            <ul>
              {preview.lines.map((line) => (
                <li key={line.conceptId}>
                  {line.productName} · {line.saleOption} ({line.chinaOption}) · {line.quantity}개 · 예상{" "}
                  {line.estimatedCostKrw.toLocaleString("ko-KR")}원
                </li>
              ))}
            </ul>
            <button
              type="submit"
              value="confirm"
              disabled={busy}
              className="rounded-lg bg-emerald-700 px-4 py-2 font-bold text-white"
            >
              이번 차시에 신규소싱 확정
            </button>
          </div>
        )}
        <p role="status" className="text-sm">
          {busy ? "예약 정보를 확인하고 있습니다." : notice}
        </p>
      </form>
    </details>
  );
}
