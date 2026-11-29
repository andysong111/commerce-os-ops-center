import type { BackgroundStatus } from "@/lib/aiSaurusBulkDetailBackground";
import type { AiSaurusBatchProduct } from "@/lib/aiSaurusBulkDetailTypes";

export default function AiSaurusCardStatus({item, phase, sending, fallback}: {
  item: AiSaurusBatchProduct; phase?: BackgroundStatus["phase"]; sending?: boolean; fallback: string;
}) {
  const running = item.stage === "running";
  const producing = running && (Boolean(item.dispatch?.providerJobId) || phase === "started");
  const spinning = running && (producing || sending || !phase || phase === "missing" || phase === "collecting");
  const label = producing ? "제작 중" + (item.dispatch?.progress == null ? "" : " " + item.dispatch.progress + "%") :
    sending ? "제작 요청 중" : !running ? fallback : phase === "review" ? "판매 옵션 검토 대기" :
    phase === "attention" ? "사용자 확인 필요" : phase === "failed" ? "수집 확인 필요" : "1688 정보 수집 중";
  return <span role="status" className="inline-flex items-center gap-1.5">
    {spinning && <span aria-hidden="true" data-saurus-spinner="" className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border-2 border-blue-200 border-t-blue-700 motion-safe:animate-spin" />}
    {label}
  </span>;
}
