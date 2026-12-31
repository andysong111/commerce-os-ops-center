import type { BackgroundStatus } from "@/lib/aiSaurusBulkDetailBackground";
import type { AiSaurusBatchProduct } from "@/lib/aiSaurusBulkDetailTypes";

export default function AiSaurusCardStatus({item, phase, sending, fallback}: {
  item: AiSaurusBatchProduct; phase?: BackgroundStatus["phase"]; sending?: boolean; fallback: string;
}) {
  const running = item.stage === "running";
  if (running && item.dispatch?.attention) {
    const label = {quality:"이미지 확인 필요", analysis:"분석 복구 필요", provider:"제작 결과 확인 필요", input:"수집 자료 확인 필요"};
    return <span role="status" className="rounded bg-amber-100 px-2 py-1 text-amber-900">{label[item.dispatch.attention]}</span>;
  }
  const producing = running && (Boolean(item.dispatch?.providerJobId) || phase === "started");
  const spinning = running && (producing || sending || !phase || phase === "collecting");
  const label = phase === "started" && !item.dispatch?.providerJobId ? "제작 접수 확인 중" : producing ? "제작 중" + (item.dispatch?.progress == null ? "" : " " + item.dispatch.progress + "%") :
    sending ? "제작 요청 중" : !running ? fallback : phase === "review" ? "판매 옵션 검토 대기" :
    phase === "missing" ? "수집 창 연결 필요" : phase === "attention" ? "사용자 확인 필요" : phase === "failed" ? "수집 확인 필요" : "1688 정보 수집 중";
  return <span role="status" className="inline-flex items-center gap-1.5">
    {spinning && <span aria-hidden="true" data-saurus-spinner="" className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border-2 border-blue-200 border-t-blue-700 motion-safe:animate-spin" />}
    {label}
  </span>;
}
