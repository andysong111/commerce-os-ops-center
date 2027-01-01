type RequestedRun = { id: string; runId: string; batchId: string };
type Job = { run_id: string; batch_id: string; launch_item_id: string; archived_at?: string | null };

export function verifySeoEnqueue(
  runs: RequestedRun[],
  response: Record<string, unknown>,
) {
  const expected = new Map(runs.map(run => [run.runId, run]));
  const jobs = response.jobs;
  if (!runs.length || expected.size !== runs.length || response.ok !== true ||
      response.requestedCount !== runs.length || !Array.isArray(jobs) || !jobs.length ||
      !Array.isArray(response.excluded) || !Array.isArray(response.missing)) {
    throw new Error("SEO 접수 내역이 불완전합니다. 원래 작업 번호로 접수를 확인하세요.");
  }
  const accepted = new Set<string>();
  for (const job of jobs as Job[]) {
    const run = expected.get(job?.run_id);
    if (!run || run.id !== job.launch_item_id || run.batchId !== job.batch_id ||
        job.archived_at || accepted.has(job.run_id)) {
      throw new Error("SEO 상품·묶음·접수 번호가 맞지 않습니다. 기존 접수를 확인하세요.");
    }
    accepted.add(job.run_id);
  }
  const reasons = [...response.excluded, ...response.missing];
  if (accepted.size + reasons.length !== runs.length ||
      reasons.some(reason => typeof reason !== "string" || !reason.trim())) {
    throw new Error("일부 상품의 접수 여부를 확인할 수 없습니다. 같은 등록회차를 확인하세요.");
  }
  return { accepted, reasons: reasons as string[] };
}

// A global list can be truncated before the newly enqueued jobs. Only read the
// selected runs, in small groups to keep the URL and PostgREST filters bounded.
export async function readSeoHandoffJobs<T extends Job>(
  ids: string[],
  read: (query: URLSearchParams) => Promise<Record<string, unknown>>,
) {
  const wanted = [...new Set(ids)];
  const byId = new Map<string, T>();
  for (let offset = 0; offset < wanted.length; offset += 20) {
    const group = wanted.slice(offset, offset + 20);
    const query = new URLSearchParams();
    for (const id of group) query.append("runId", id);
    const result = await read(query);
    if (result.ok !== true || !Array.isArray(result.jobs)) {
      throw new Error("SEO 등록 원장 응답이 누락됐습니다. 접수 내역을 확인하세요.");
    }
    for (const job of result.jobs as T[]) {
      if (!group.includes(job?.run_id) || !job.launch_item_id || job.archived_at || byId.has(job.run_id)) {
        throw new Error("SEO 등록 원장에 다른 회차 또는 중복 접수가 있습니다.");
      }
      byId.set(job.run_id, job);
    }
  }
  if (byId.size !== wanted.length) {
    throw new Error("SEO 원장에서 " + (wanted.length - byId.size) + "개 접수를 찾지 못해 인계를 보류했습니다. 재등록 전에 기존 작업을 확인하세요.");
  }
  return wanted.map(id => byId.get(id)!);
}
