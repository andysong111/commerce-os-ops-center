import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
const run = promisify(execFile);

export async function prepareInboundAfterReview(agentRoot, draftId) {
  try {
    const script = fileURLToPath(
      new URL("./run-inbound-voucher.ps1", import.meta.url),
    );
    const { stdout } = await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        script,
        "-Action",
        "stage",
        "-DraftId",
        draftId,
        "-AgentRoot",
        agentRoot,
      ],
      { windowsHide: true, timeout: 120000 },
    );
    const result = JSON.parse(stdout.trim());
    if (result.ok !== true || !result.hash)
      throw new Error("INBOUND_STAGE_UNVERIFIED");
    return (
      "입고 전표 준비 · " +
      result.items +
      "품목 · 실입고 " +
      result.quantity.toLocaleString("ko-KR") +
      "개"
    );
  } catch (error) {
    const detail = String(error.stderr || "").match(
      /"code":"([A-Z0-9_:]+)"/,
    )?.[1];
    if (
      detail === "INBOUND_VOUCHER_PHYSICAL" ||
      detail === "INBOUND_VOUCHER_INVOICE"
    )
      return "입고 전표 · 실입고 확정과 배송대행 청구액 저장 후 준비 가능";
    return "입고 전표 준비 보류 · " + (detail || "업무 PC 연결 확인");
  }
}
