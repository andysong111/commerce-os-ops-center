import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { verifySeoEnqueue, readSeoHandoffJobs } from "../src/lib/seoBatchHandoff.ts";
import * as registry from "../src/lib/productGroupMarketRegistry.ts";
import { buildSeoRunAutoRegistrationPatch } from "../src/lib/seoRunOneClickRegistration.ts";

const requests = Array.from({ length: 50 }, (_, i) => ({
  id: "item-" + i, runId: "seo-run-fixture-" + i, batchId: "seo-bulk-offline-01",
}));
const jobs = requests.map(r => ({
  run_id: r.runId, launch_item_id: r.id, batch_id: r.batchId, archived_at: null,
}));
const receipt = { ok: true, jobs, requestedCount: 50, missing: [], excluded: [] };

test("상품별 실제 회차·상품·묶음이 맞을 때만 접수한다", () => {
  assert.equal(verifySeoEnqueue(requests, receipt).accepted.size, 50);
  const split = verifySeoEnqueue(requests, { ...receipt, jobs: jobs.slice(2), missing: ["item-0"], excluded: ["item-1 품절"] });
  assert.equal(split.accepted.size, 48);
  assert.equal(split.reasons.length, 2);
  for (const patch of [{ ok: false }, { jobs: null }, { jobs: [] }, { jobs: jobs.slice(1) },
    { jobs: [jobs[1], ...jobs.slice(1)] }, { requestedCount: 51 },
    ...[{ archived_at: "today" }, { launch_item_id: "other" }, { batch_id: "foreign" }, { run_id: "foreign" }]
      .map(x => ({ jobs: [{ ...jobs[0], ...x }, ...jobs.slice(1)] }))]) {
    assert.throws(() => verifySeoEnqueue(requests, { ...receipt, ...patch }));
  }
});

test("동일 회차는 한 번, 600건 뒤의 신규 접수도 번호로 20개씩 조회한다", async () => {
  const queries = [];
  const ids = jobs.map(j => j.run_id);
  const fresh = await readSeoHandoffJobs([...ids, ids[0]], async query => {
    const group = query.getAll("runId");
    queries.push(group.length);
    return { ok: true, jobs: jobs.filter(j => group.includes(j.run_id)).reverse() };
  });
  assert.deepEqual(queries, [20, 20, 10]);
  assert.deepEqual(fresh, jobs);
  assert.deepEqual(await readSeoHandoffJobs([], () => assert.fail("empty")), []);
  for (const invalid of [{ ok: true }, { jobs: [] }, { ok: true, jobs: [] },
    { ok: true, jobs: [jobs[1]] }, { ok: true, jobs: [jobs[0], jobs[0]] }]) {
    await assert.rejects(readSeoHandoffJobs([ids[0]], async () => invalid));
  }
});

test("상품출시 직접 인계도 접수 숫자만 일치하거나 다른 회차가 섞이면 보류한다", async () => {
  const source = readFileSync("public/product-launch-tracker-app/seo-title-ledger-handoff.js", "utf8");
  const part = source.slice(source.indexOf("async function enqueueOneClickRuns"), source.indexOf("function normalizeRunItem"));
  const body = { ...receipt, insertedCount: jobs.length, existingCount: 0 };
  const run = new Function("fetch", "SEO_RUN_API", "readCustomBlockedTerms", "list", part + "\nreturn enqueueOneClickRuns")(
    async () => ({ ok: true, json: async () => body }), "/local", () => [], v => v);
  assert.equal((await run(requests[0].batchId, requests)).acceptedCount, 50);
  body.jobs = [...jobs.slice(1), jobs[2]];
  await assert.rejects(run(requests[0].batchId, requests));
  delete body.jobs;
  await assert.rejects(run(requests[0].batchId, requests));
});

// Exercise the real queue functions with a closed set of in-memory adapters.
// Network and environment are supplied locally and never fall through to the host.
function queueFixture({ lost, dispatchStatus = 204, noClaim = false } = {}) {
  const source = readFileSync("src/lib/seoRunShoplingRegistrationQueue.ts", "utf8");
  const compiled = ts.transpileModule(source + "\nexport { startRegistrationRun, eligibleStartRuns, normalizeSeoFinal };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const events = [];
  const storage = async (url, init, options) => {
    const path = new URL(url);
    const value = init.body && JSON.parse(init.body);
    events.push({ url: path, method: init.method, value, options });
    if (init.method === "PATCH" && path.searchParams.get("select") === "run_id") {
      return { body: noClaim ? [] : [{ run_id: "job" }] };
    }
    if (init.method === "POST") {
      if (lost) throw Error("network timeout");
      return { body: [value] };
    }
    return { body: [] };
  };
  const adapters = {
    ...registry,
    createSupabaseAdminHeaders: () => ({}),
    readProductLaunchStorageJson: storage,
    readProductLaunchState: async () => ({ state_payload: { items: [{ id: "item", orderOptions: [{}] }] } }),
    withSavedLaunchDispatch: async x => x, receiptScopedCard: x => x,
    buildProductLaunchStockStatusIndex: () => ({}), loadProductLaunchShoplingStockSnapshot: async () => [],
    classifyProductLaunchStockAvailability: () => ({}), productLaunchStockBlockReason: () => "",
    needsShoplingSelfCodeRotation: () => false, loadFixedRegistrationCosts: async () => new Map(),
    applyProductLaunchStockAvailability: x => x, buildProductLaunchShoplingPayload: () => ({ channels: [] }),
    requireDispatchParts: () => {}, writeProductLaunchState: async () => {},
    reconcileProductLaunchNormalizedAfterLegacyItems: async () => {},
    randomUUID: () => "offline-random-id",
  };
  const exported = {};
  new Function("exports", "require", "process", "fetch", compiled)(
    exported, () => adapters, { env: { SHOPLING_UPLOAD_REPO: "offline/mock", GITHUB_ACTIONS_TOKEN: "fixture" } },
    async () => { events.push({ method: "dispatch" }); return { status: dispatchStatus }; });
  return { ...exported, events };
}

const config = { supabaseUrl: "https://fixture.invalid", secretKey: "" };
const seoFinal = {
  searchKeywords: Array.from({ length: 10 }, (_, i) => "검증어" + i),
  mallTitles: registry.PRODUCT_GROUP_MARKET_REGISTRY.map((market, i) => ({ ...market, title: "상품명" + i })),
};
const run = {
  run_id: "job", launch_item_id: "item", owner_id: "owner", registration_job_id: "",
  run_created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:01Z",
  result_payload: { seoFinal }, input_payload: { autoQueueShoplingRegistration: true },
  ...buildSeoRunAutoRegistrationPatch({ autoQueueShoplingRegistration: true }, "idle", {}, "now"),
};

test("쇼핑몰 30곳과 검색어 10개가 맞으면 원래 회차를 한 번 인계한다", async () => {
  const q = queueFixture();
  const result = await q.startRegistrationRun(config, run);
  assert.equal(result.started, true, result.error);
  assert.equal(q.events.filter(e => e.method === "dispatch").length, 1);
  const query = q.events[0].url.searchParams;
  for (const field of ["run_id", "updated_at", "owner_id", "launch_item_id", "registration_status"]) {
    assert.equal(query.get(field), "eq." + run[field]);
  }
  assert.equal(query.get("registration_job_id"), "eq.");
  const insert = q.events.findIndex(e => e.method === "POST");
  assert.equal(q.events[insert].options.attempts, 1);
  assert.equal(q.events[insert - 1].value.registration_payload.pendingUploadId, q.events[insert].value.id);
  assert.equal(q.events[insert + 1].value.registration_job_id, q.events[insert].value.id);
  assert.equal(q.events[insert + 2].method, "dispatch");
  assert.equal(q.normalizeSeoFinal({ seoFinal: { ...seoFinal, mallTitles: seoFinal.mallTitles.slice(1) } }), null);
});

test("실행권 경합과 등록 응답 유실은 재전송하지 않는다", async () => {
  const other = queueFixture({ noClaim: true });
  assert.equal((await other.startRegistrationRun(config, run)).deferred, true);
  assert.equal(other.events.length, 1);
  const lost = queueFixture({ lost: true });
  assert.equal((await lost.startRegistrationRun(config, run)).retryable, false);
  assert.equal(lost.events.filter(e => e.method === "POST").length, 1);
  assert.equal(lost.events.some(e => e.method === "dispatch"), false);
  assert.ok(lost.events.at(-1).value.registration_payload.pendingUploadId);
  const unknown = queueFixture({ dispatchStatus: 503 });
  assert.equal((await unknown.startRegistrationRun(config, run)).deferred, true);
  assert.ok(unknown.events.at(-1).value.registration_payload.dispatchUnconfirmedAt);
  assert.equal(unknown.events.some(e => e.value?.status === "failed"), false);
});

test("대기 중인 상품과 같은 소유자의 중복 접수를 제외해도 서로 다른 상품은 계속 처리한다", () => {
  const { eligibleStartRuns } = queueFixture();
  const busy = { ...run, registration_job_id: "existing" };
  const ready = { ...run, launch_item_id: "other" };
  const paused = { ...run, launch_item_id: "retry", registration_payload: { nextRetryAt: "2100-01-01" } };
  assert.deepEqual(eligibleStartRuns([run, busy, paused, ready], 1), [ready]);
  assert.deepEqual(eligibleStartRuns([run, { ...run, registration_status: "submitting", updated_at: new Date().toISOString() }], 1), []);
});
