import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { strFromU8, unzipSync } from "fflate";
import { GET } from "../src/app/api/shopling-market-group-canary/v0351/download/route.ts";

const response = await GET();
const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
const asset = (name) => strFromU8(files[name]);
const background = asset("background-root.mjs");
const content = asset("content-group-canary.mjs");
const agent = asset("shopling-market-auto-agent.mjs");
const runId = "canary-group-v030-serial-fixture-0001";
const pendingJob = "12345678-1234-4123-8123-123456789abc";
const task = { goodsKey: "807001", claimEpoch: "epoch", ptnGoodsCd: "DM1_fixture" };
const url = "https://kt.shopling.co.kr/prodlinkage/goods_mallRegLst.phtml";

test("generated v0.3.51 installer recognizes the actual kt A18 popup URLs and keeps the A19 guard", () => {
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(asset("manifest.json")).version, "0.3.51");
  assert.match(asset("commerce-os-market-auto-bridge.mjs"), /market-auto-handoff-v0351/);
  assert.doesNotMatch(asset("commerce-os-market-auto-bridge.mjs"), /market-auto-handoff-v0330/);
  for (const pathname of ["idChoice", "preProdChoice"]) {
    assert.match(content, new RegExp('includes\\(location\\.hostname\\) && .*goods_mallReg_' + pathname));
  }
  assert.match(agent, /"\/login\.phtml","\/prodlinkage\/goods_mallReg_failList\.phtml"/);
});

test("the browser reuses one existing control tab without reload, a new window or a login tab", async () => {
  const injected = [];
  let loggedIn = false;
  const tabs = [
    { id: 1, status: "complete", url }, // existing assigned worker is not a control tab
    { id: 2, status: "complete", url },
    { id: 3, status: "complete", url },
  ];
  const context = vm.createContext({
    chrome: { tabs: { onUpdated: { addListener() {} } }, scripting: {
      async executeScript(spec) {
        if (spec.func) return [{ result: loggedIn }];
        injected.push(spec.target.tabId);
      },
    } },
    getWorkerMeta: async () => [{ tabIds: [1] }],
    assignmentArray: (meta) => meta,
    marketAutoQueryTabs: async () => tabs,
    marketCoordinatorA18UrlV0349: (address) => address === url,
  });
  vm.runInContext(background.slice(background.indexOf("let a18BootstrapOperationV0351"),
    background.indexOf("// No recovery of unrelated/pre-existing result tabs")), context);
  const calls = await vm.runInContext("Promise.all([bootstrapExistingA18V0351(), bootstrapExistingA18V0351(), bootstrapExistingA18V0351()])", context);
  assert.equal(calls[0].id, 2);
  assert.deepEqual(injected, [2, 2]); // runtime and top-level agent, both on the same tab
  assert.equal(await vm.runInContext("bootstrapExistingA18V0351().then(tab => tab.id)", context), 2);
  assert.deepEqual(injected, [2, 2]);
  tabs.splice(1);
  assert.equal(await vm.runInContext("bootstrapExistingA18V0351()", context), null);
  tabs.push({ id: 4, status: "complete", url: "https://kt.shopling.co.kr/" });
  assert.equal(await vm.runInContext("bootstrapExistingA18V0351()", context), null);
  loggedIn = true;
  assert.equal((await vm.runInContext("bootstrapExistingA18V0351()", context)).id, 4);
  assert.deepEqual(injected, [2, 2, 4, 4]);
});

test("a stale first handoff refreshes only its original job IDs while a fresh intent stays stable", async () => {
  const state = {};
  const input = { orchestrationId: "original-run", startedAt: 1, jobIds: [pendingJob] };
  const intent = "intent";
  state[intent] = { status: "pending", createdAt: 1, autoOrchestrationId: input.orchestrationId, jobIds: [pendingJob] };
  const context = vm.createContext({
    ACTIVE_KEY: "active", QUEUE_KEY: "queue", INTENT_KEY: intent, input,
    get: async () => state, set: async (values) => Object.assign(state, values),
    Date: { now: () => 120001 },
  });
  vm.runInContext(agent.slice(agent.indexOf("  async function ensureIntent("), agent.indexOf("  async function auditAndReport(")), context);
  assert.equal(await vm.runInContext("ensureIntent(input)", context), true);
  assert.equal(state[intent].createdAt, 120001);
  assert.deepEqual(state[intent].jobIds, [pendingJob]);
  assert.equal(await vm.runInContext("ensureIntent(input)", context), false);
  state.queue = { status: "running", startedAt: 120001 };
  assert.equal(await vm.runInContext("ensureIntent(input)", context), false);
});

test("serial coordinator opens one code and advances only after original result plus server confirmation", async () => {
  const storage = { commerceOsShoplingA18PilotV0351: { status: "automatic" } };
  const calls = [];
  let queue = { status: "running", jobIds: [pendingJob], batchRunId: runId, results: [] };
  let marketStatus = "pending";
  let openResponse = null; // detached after the original window opened
  let nextTask = task;
  const context = vm.createContext({
    selectionCoordinating: false, Date,
    COORDINATOR_CLAIM_MESSAGE_V0349: "coordinator", SELECTED_STATUS_MESSAGE: "status",
    SELECTED_CLAIM_MESSAGE: "claim", OPEN_WORKERS_MESSAGE: "open",
    storageGet: async () => storage, workerContext: async () => ({ worker: false }),
    isProductListUi: () => true, activateSelectionIntent: async () => {},
    getSelectionQueue: async () => queue, saveSelectionQueue: async (value) => (queue = value),
    initializeWorkerStates: async () => {}, finishSelectionQueue: async () => {},
    text: (value) => String(value ?? ""),
    sendMessage: async (msg) => {
      calls.push(msg);
      if (msg.type === "coordinator") return { granted: true };
      if (msg.type === "claim") return { ok: true, tasks: [nextTask, { goodsKey: "807003" }] };
      if (msg.type === "status") return { ok: true, rows: [{ goodsKey: task.goodsKey, marketStatus }] };
      if (msg.type === "open") return openResponse;
    },
  });
  vm.runInContext(content.slice(content.indexOf("  async function reserveSerialA18StepV0351("),
    content.indexOf("  async function startSelectedQueue(")), context);
  const tick = () => vm.runInContext("selectedCoordinatorTick()", context);
  const openCalls = () => calls.filter((msg) => msg.type === "open");
  await tick();
  assert.equal(openCalls().length, 1);
  assert.equal(openCalls()[0].tasks.length, 1);
  assert.equal(openCalls()[0].tasks[0].goodsKey, task.goodsKey);
  await tick();
  marketStatus = "sent";
  await tick(); // server status without an original result
  assert.equal(openCalls().length, 1);
  assert.equal(queue.serialA18V0351.task.goodsKey, task.goodsKey);
  storage["commerceOsShoplingA18StepsV0351:" + runId + ":" + task.goodsKey] = { result: {} };
  await tick();
  nextTask = { ...task, goodsKey: "807002" };
  openResponse = { ok: true };
  await tick();
  assert.equal(openCalls().length, 2);
  assert.equal(openCalls()[1].tasks[0].goodsKey, "807002");
});

test("only the original popup chain can reserve each submit, and a repeated source click gets no second grant", async () => {
  const storage = {};
  const calls = [];
  const assignment = { goodsKey: task.goodsKey, status: "active", tabIds: [9, 10, 11], rootTabId: 9 };
  let allowArm = true;
  const context = vm.createContext({
    URL, Date,
    chrome: { tabs: { onUpdated: { addListener() {} } }, storage: { local: {
      async get(key) { return { [key]: storage[key] }; }, async set(values) { Object.assign(storage, values); },
    } } },
    getWorkerMeta: async () => ({ runId }), findAssignment: () => assignment,
    isShoplingResultUrl: (href) => href.endsWith("/prod_a/prod_rgst_rspt.phtml"),
    text: (value) => String(value ?? ""), api: async (value) => {
      calls.push(value);
      return { ok: true, armed: allowArm && value.action === "arm-submit" };
    },
  });
  vm.runInContext(background.slice(background.indexOf("let a18BootstrapOperationV0351"),
    background.indexOf("// No recovery of unrelated/pre-existing result tabs")), context);
  const sender = (id, openerTabId, pathname, frameId = 0) => ({
    tab: { id, openerTabId }, url: "https://kt.shopling.co.kr" + pathname, frameId, documentId: pathname,
  });
  const attempt = (step, from) => context.reserveA18StepV0351({ runId, goodsKey: task.goodsKey, step }, from);
  const register = sender(9, null, "/prodlinkage/goods_mallRegLst.phtml");
  const choice = sender(10, 9, "/prodlinkage/goods_mallReg_idChoice.phtml");
  const submit = sender(11, 10, "/prodlinkage/goods_mallReg_preProdChoice.phtml");
  assert.equal((await attempt("register", register)).ok, true);
  assert.equal((await attempt("register", register)).ok, false);
  assert.equal((await attempt("choose", { ...choice, tab: { id: 10, openerTabId: 8 } })).ok, false);
  assert.equal((await attempt("choose", choice)).ok, true);
  assert.equal((await attempt("submit", submit)).ok, true);
  assert.equal((await attempt("submit", submit)).ok, false);
  const packet = { runId, goodsKey: task.goodsKey, reasonCode: "result" };
  assert.equal((await context.reportOriginalA18ResultV0351(packet, sender(11, 10, "/prod_a/prod_rgst_rspt.phtml", 1))).ok, false);
  assert.deepEqual(calls.map((entry) => entry.action), ["arm-submit"]);
  assert.equal((await context.reportOriginalA18ResultV0351(packet, sender(11, 10, "/prod_a/prod_rgst_rspt.phtml"))).ok, true);
  assert.deepEqual(calls.map((entry) => entry.action), ["arm-submit", "report"]);
  allowArm = false;
  assignment.goodsKey = "807002";
  const blocked = (step, from) => context.reserveA18StepV0351({ runId, goodsKey: "807002", step }, from);
  assert.equal((await blocked("register", register)).ok, false);
  assert.equal((await blocked("register", register)).ok, false);
  assert.equal((await blocked("choose", choice)).ok, false);
  assert.deepEqual(calls.map((entry) => entry.action), ["arm-submit", "report", "arm-submit"]);
});

test("first install holds transmission and the pilot spends exactly one authorization before waiting", async () => {
  const pilotKey = "commerceOsShoplingA18PilotV0351";
  const queue = { status: "running", batchRunId: runId, startedAt: 1 };
  const owner = { tab: { id: 7, url }, frameId: 0 };
  const popup = { url: "chrome-extension://fixture/popup.html" };
  const storage = { queue, lease: { tabId: 7, frameId: 0, scope: "queue:1", expiresAt: Date.now() + 60000 } };
  const context = vm.createContext({
    Date, MARKET_COORDINATOR_QUEUE_KEY_V0349: "queue", MARKET_COORDINATOR_LEASE_KEY_V0349: "lease",
    chrome: {
      runtime: { getURL: (path) => "chrome-extension://fixture/" + path }, tabs: { onUpdated: { addListener() {} } },
      storage: { local: {
        async get(input) {
          return Object.fromEntries([input].flat().map((key) => [key, storage[key]]));
        },
        async set(values) { Object.assign(storage, values); },
      } },
    },
    marketCoordinatorA18UrlV0349: (address) => address === url,
  });
  vm.runInContext(background.slice(background.indexOf("let a18BootstrapOperationV0351"),
    background.indexOf("// No recovery of unrelated/pre-existing result tabs")), context);
  const start = (row) => context.verifyA18WorkerStartV0351(runId, row, owner);
  const command = (action, sender = popup, fields = {}) => context.changeA18PilotV0351({ action, ...fields }, sender);
  assert.equal(await start(task), false);
  assert.equal((await command("arm", owner)).ok, false);
  assert.equal((await command("arm")).ok, true);
  queue.serialA18V0351 = { task };
  assert.equal(await start(task), true);
  assert.equal(storage[pilotKey].status, "running");
  const next = { ...task, goodsKey: "807002" };
  assert.equal(await start(next), false);
  assert.equal((await command("resume")).ok, false);
  assert.equal((await command("result", owner, { goodsKey: task.goodsKey, outcome: "sent" })).ok, false);
  storage["commerceOsShoplingA18StepsV0351:" + runId + ":" + task.goodsKey] = { result: { tabId: 10 } };
  assert.equal((await command("result", owner, { goodsKey: task.goodsKey, outcome: "sent" })).ok, true);
  delete queue.serialA18V0351;
  assert.equal(await start(next), false);
  assert.equal(storage[pilotKey].status, "verified");
  assert.equal((await command("resume")).ok, true);
  queue.serialA18V0351 = { task: next };
  assert.equal(await start(next), true);
});

test("A18 active tab gate accepts KT and original HTTPS only, before exact frame binding", async () => {
  const popup = asset("popup.js");
  let tabs = [];
  const ctx = vm.createContext({ chrome: { tabs: { async query(filter) {
    assert.deepEqual({...filter}, { active: true, currentWindow: true });
    return tabs;
  } } } });
  const start = popup.indexOf("async function activeA18Tab()");
  const end = popup.indexOf("function sleep(", start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(popup.slice(start, end), ctx);
  for (const host of ["a", "kt"]) {
    for (const path of ["/", "/prodlinkage/goods_mallRegLst.phtml?search=1"]) {
      tabs = [{id: 17, url: "https://" + host + ".shopling.co.kr" + path}];
      assert.equal(await ctx.activeA18Tab(), tabs[0], tabs[0].url);
    }
  }
  for (const invalid of ["http://a.shopling.co.kr/", "http://kt.shopling.co.kr/",
    "https://x.shopling.co.kr/", "https://kt.shopling.co.kr.other.invalid/",
    "https://kt.shopling.co.kr@other.invalid/", "https://kt.shopling.co.kr:8443/",
    "https://other.invalid/?https://kt.shopling.co.kr/", "", undefined]) {
    tabs = [{id: 17, url:invalid}];
    assert.equal(await ctx.activeA18Tab(), null);
  }
  for (tabs of [[], [{url}], [{id: 17,url,pendingUrl:"https://other.invalid/"}],
    [{id: 17,url}, {id: 19,url}]]) assert.equal(await ctx.activeA18Tab(), null);
});
test("A18 uses one live nested document and an unspent pilot never authorizes a different queue", async () => {
  const pilotKey = "commerceOsShoplingA18PilotV0351";
  const owner = { tab: { id: 7, url: "https://kt.shopling.co.kr/" }, frameId: 15, documentId: "target", url };
  const popup = { url: "chrome-extension://fixture/popup.html" };
  const queue = { status: "running", batchRunId: runId, startedAt: 1 };
  const lease = { tabId: 7, frameId: 15, scope: "queue:1", expiresAt: Date.now()+60000 };
  const storage = { queue, lease, [pilotKey]: {status:"armed", runId:runId+"-old"} };
  const target = {frameId:15, documentId:"target", result:url};
  let rows = [target];
  const context = vm.createContext({
    Date, URL, MARKET_COORDINATOR_QUEUE_KEY_V0349:"queue", MARKET_COORDINATOR_LEASE_KEY_V0349:"lease",
    chrome: {
      runtime:{getURL: (path) => "chrome-extension://fixture/"+path}, tabs:{onUpdated:{addListener(){}}},
      scripting:{async executeScript({target}) {
        assert.equal(target.tabId,7);
        assert.equal(target.allFrames,true);
        return rows;
      }},
      storage:{local:{async get(keys) {
        return Object.fromEntries([keys].flat().map(k=>[k,storage[k]]));
      },async set(values){Object.assign(storage,values);}}},
    },
    marketCoordinatorA18UrlV0349: (address)=>address===url,
    isAdminControlUrl:(address)=>address===owner.tab.url,
  });
  vm.runInContext(background.slice(background.indexOf("let a18BootstrapOperationV0351"),
    background.indexOf("// No recovery of unrelated/pre-existing result tabs")),context);
  const start = (from=owner)=>context.verifyA18WorkerStartV0351(runId,task,from);
  const command = action=>context.changeA18PilotV0351({action},popup);
  queue.serialA18V0351={task};
  assert.equal(await start(),false);
  delete queue.serialA18V0351;
  assert.equal((await command("status")).status,"waiting");
  assert.equal(storage[pilotKey].runId,runId+"-old");
  assert.equal((await command("arm")).ok,true);
  queue.serialA18V0351={task};
  for(const bad of [{documentId:"stale"},{frameId:9},{url:url+"-other"},{tab:{id:7,url:"http://kt.shopling.co.kr/"}}])
    assert.equal(await start({...owner,...bad}),false);
  rows=[target,{...target,frameId:20}];
  assert.equal(await start(),false);
  rows=[];
  assert.equal(await start(),false);
  rows=[target];
  assert.equal(await start(),true);
  assert.equal(await start(),false);
  delete queue.serialA18V0351;
  queue.batchRunId=runId+"-next";
  assert.equal((await command("arm")).ok,false);
});
