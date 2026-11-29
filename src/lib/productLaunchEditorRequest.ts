const transientStatuses = new Set([408, 409, 425, 429, 502, 503, 504]);
const retryDelays = [0, 300, 900];

export async function requestLaunchEditorJson<T extends Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
  retryable = true,
): Promise<T> {
  for (const [index, delay] of retryDelays.entries()) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const canRetry = retryable && index < retryDelays.length - 1;
    let response: Response;
    try {
      response = await fetch(url, {
        ...init, credentials: "same-origin", cache: "no-store",
        headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
      });
    } catch (error) {
      if (canRetry && error instanceof TypeError) continue;
      throw error;
    }
    const body = (await response.json().catch(() => ({}))) as T;
    if (response.ok && body.ok === true) return body;
    if (canRetry && transientStatuses.has(response.status)) continue;
    throw new Error(String(body.message ?? "").trim() || String(body.error ?? "").trim() || `HTTP ${response.status}`);
  }
  throw new Error("요청에 실패했습니다.");
}
