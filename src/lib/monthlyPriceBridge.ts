import { MONTHLY_PRICE_BRIDGE } from "./monthlyPriceContract";
export type BridgeReply = { ok: boolean; error?: string; version?: string; observation?: unknown; report?: Record<string, unknown>; loginState?: "READY" | "WAITING" | "CLOSED" };
export function monthlyPriceBridge(command: string, payload: Record<string, unknown> = {}, timeoutMs = 40000): Promise<BridgeReply> {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const cleanup = () => { window.removeEventListener("message", receive); window.clearTimeout(timer); };
    const receive = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== location.origin || event.data?.channel !== MONTHLY_PRICE_BRIDGE || event.data.direction !== "response" || event.data.requestId !== requestId) return;
      cleanup();
      const response = event.data.response as BridgeReply;
      if (!response?.ok) reject(new Error(response?.error || "MONTHLY_PRICE_EXTENSION_FAILED")); else resolve(response);
    };
    const timer = window.setTimeout(() => { cleanup(); reject(new Error("MONTHLY_PRICE_EXTENSION_NOT_CONNECTED")); }, timeoutMs);
    window.addEventListener("message", receive);
    window.postMessage({ channel: MONTHLY_PRICE_BRIDGE, direction: "request", requestId, command, payload }, location.origin);
  });
}
