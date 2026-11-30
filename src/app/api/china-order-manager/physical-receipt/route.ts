import { loadInternalChinaOndolpassReceiptContext } from "@/lib/internalChinaOndolpassReceiptObservation";
import { physicalReceiptFromObservation } from "@/lib/ondolpassPhysicalReceipt";
import { confirmPhysicalReceipt } from "@/lib/ondolpassPhysicalReceiptStore";
import { resolveProductLaunchIdentity } from "@/lib/productLaunchTrackerServer";

export async function POST(request: Request) {
  const identity = await resolveProductLaunchIdentity(request);
  if (!identity.ok) return Response.json(identity.body, { status: identity.status });
  const input = await request.json().catch(() => null);
  if (!/^fast-purchase-draft:[a-f0-9]{20}$/.test(input?.draftId ?? "")) {
    return Response.json({ ok: false, message: "발주 차시를 확인하세요." }, { status: 400 });
  }
  try {
    const context = await loadInternalChinaOndolpassReceiptContext(input.draftId);
    const observation = context.observation;
    const receipt = observation && observation.evidenceHash === context.evidenceHash && physicalReceiptFromObservation(observation);
    if (!receipt || receipt.snapshotHash !== input.snapshotHash || receipt.evidenceHash !== input.evidenceHash ||
        receipt.quantity !== input.quantity) {
      return Response.json({ ok: false, message: "현재 온돌패스 수량과 주문 연결을 다시 확인하세요." }, { status: 409 });
    }
    await confirmPhysicalReceipt(receipt);
    return Response.json({ ok: true, quantity: receipt.quantity, snapshotHash: receipt.snapshotHash });
  } catch {
    return Response.json({ ok: false, message: "실입고 수량 저장 여부를 확인할 수 없습니다. 새로고침해 주세요." }, { status: 503 });
  }
}
