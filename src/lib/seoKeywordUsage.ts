import { AsyncLocalStorage } from "node:async_hooks";

type State = Record<string, unknown>;
type Receipt = {
  stage: string;
  status: "pending" | "measured" | "rejected" | "unknown";
  model?: string;
  input?: number;
  cached?: number;
  output?: number;
  http?: number;
};
type Stage = {
  name: string;
  calls: Receipt[];
  reserve: () => Promise<void>;
  reserved?: Promise<void>;
  reservationFailed?: boolean;
};

// No prompts, credentials, model output or provider-specific request headers
// enter the durable checkpoint. Each worker may process several runs at once.
const current = new AsyncLocalStorage<Stage>();
export function withSeoUsage<T>(
  name: string, state: State, reserve: (pending: State) => Promise<void>, work: () => Promise<T>,
) {
  if (state.keywordUsagePending) {
    throw new Error("이전 유료 단계 응답이 불명확해 자동 실행을 보류했습니다. 기존 사용 내역을 확인하세요.");
  }
  const calls = Array.isArray(state.keywordUsage) ? [...state.keywordUsage] : [];
  return current.run({
    name, calls,
    reserve: () => reserve({ ...state, keywordUsagePending: name }),
  }, work);
}

export function usageCheckpoint(state: State, failed = false): State {
  const stage = current.getStore();
  if (!stage?.reserved) return state;
  if (!failed && stage.reservationFailed) throw new Error("키워드 사용 예약 저장 실패");
  const unresolved = stage.calls.some(c => c.status === "unknown" || c.status === "pending");
  if (!failed && unresolved) throw new Error("키워드 사용량 또는 응답 미확인 · 자동 재호출 보류");
  return {
    ...state, keywordUsage: stage.calls.map(c => ({ ...c })),
    keywordUsagePending: unresolved ? stage.name : null,
  };
}

function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

export async function keywordResponse(url: string, init: RequestInit): Promise<Response> {
  const stage = current.getStore();
  if (!stage) return fetch(url, init);
  // One lease-bound reservation per stage, including parallel scoring batches.
  stage.reserved ??= stage.reserve().catch(error => {
    stage.reservationFailed = true;
    throw error;
  });
  await stage.reserved;
  if (stage.calls.some(c => c.status === "unknown")) {
    throw new Error("앞선 키워드 응답을 확인한 뒤 계속하세요.");
  }
  const entry: Receipt = { stage: stage.name, status: "pending" };
  stage.calls.push(entry);
  try {
    const response = await fetch(url, init);
    entry.http = response.status;
    if (!response.ok) {
      entry.status = [400, 401, 403, 404, 422, 429].includes(response.status) ? "rejected" : "unknown";
      return response;
    }
    const body = await response.clone().json();
    const usage = body?.usage;
    const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
    if (!count(usage?.input_tokens) || !count(usage?.output_tokens) ||
        !count(cached) || cached > usage.input_tokens ||
        typeof body.model !== "string" || !/^[\w.-]{1,128}$/.test(body.model)) {
      throw new Error("키워드 사용량 응답 미확인");
    }
    Object.assign(entry, { status: "measured", model: body.model,
      input: usage.input_tokens, cached, output: usage.output_tokens });
    return response;
  } catch (error) {
    entry.status = "unknown";
    throw error;
  }
}
