let a18BootstrapOperationV0351 = null;
let a18BootstrapDocumentV0351 = null;
let a18StepMutationV0351 = Promise.resolve();
let a18AgentOwnerV0351 = null;
const A18_PILOT_KEY_V0351 = "commerceOsShoplingA18PilotV0351";

function changeA18PilotV0351(message, sender) {
  const operation = a18StepMutationV0351.then(async () => {
    const leaseKey = MARKET_COORDINATOR_LEASE_KEY_V0349;
    const queueKey = MARKET_COORDINATOR_QUEUE_KEY_V0349;
    const stopKey = "commerceOsShoplingStopV0343";
    const stored = await chrome.storage.local.get([A18_PILOT_KEY_V0351, leaseKey, queueKey, stopKey]);
    const previous = stored[A18_PILOT_KEY_V0351];
    // Arming is specific to one batch. A new queue requires a new manual click.
    // Never replace a started pilot, its popup or a result awaiting reconciliation.
    const staleArm = previous?.status === "armed" && previous.runId && !previous.goodsKey
      && stored[queueKey]?.batchRunId && previous.runId !== stored[queueKey].batchRunId
      && !stored[queueKey]?.serialA18V0351?.task && !(await isSerialA18RunV0351(previous.runId));
    const pilot = !previous || staleArm ? { status: "waiting" } : previous;
    const queue = stored[queueKey];
    const queueReady = !stored[stopKey] && queue?.status === "running" && Boolean(queue.batchRunId);
    if (message.action === "result") {
      const lease = stored[leaseKey];
      if (!lease || pilot.status !== "running" || pilot.runId !== queue?.batchRunId || pilot.goodsKey !== message.goodsKey
        || queue.serialA18V0351?.task?.goodsKey !== message.goodsKey || lease?.tabId !== sender?.tab?.id
        || lease?.frameId !== sender?.frameId || lease.expiresAt <= Date.now()
        || !["sent", "already_registered"].includes(message.outcome)) return { ok: false };
      const stepKey = "commerceOsShoplingA18StepsV0351:" + pilot.runId + ":" + pilot.goodsKey;
      const steps = (await chrome.storage.local.get(stepKey))[stepKey];
      if (message.outcome === "sent" ? !steps?.result : steps?.register) return { ok: false };
      await chrome.storage.local.set({ [A18_PILOT_KEY_V0351]: {
        ...pilot, status: message.outcome === "sent" ? "verified" : "already_registered", finishedAt: Date.now(),
      } });
      return { ok: true };
    }
    if (sender?.url !== chrome.runtime.getURL("popup.html")) return { ok: false };
    if (message.action === "status") return {
      ok: true, status: queue?.status === "confirm_needed" && ["armed", "running"].includes(pilot.status) ? "needs_review" : pilot.status,
      queueReady: queueReady && !queue?.serialA18V0351?.task, goodsKey: pilot.goodsKey,
    };
    if (message.action === "arm" && queueReady && !queue.serialA18V0351?.task
      && ["waiting", "already_registered"].includes(pilot.status)) {
      await chrome.storage.local.set({ [A18_PILOT_KEY_V0351]: { status: "armed", runId: queue.batchRunId } });
      return { ok: true };
    }
    if (message.action === "resume" && pilot.status === "verified" && queueReady
      && !queue.serialA18V0351?.task && pilot.runId === queue.batchRunId) {
      await chrome.storage.local.set({ [A18_PILOT_KEY_V0351]: { ...pilot, status: "automatic" } });
      return { ok: true };
    }
    return { ok: false };
  });
  a18StepMutationV0351 = operation.catch(() => null);
  return operation;
}

function isNextA18DocumentV0351(sender, previous) {
  if (!previous || sender.documentId === previous.documentId) return false;
  return (sender.tab.id === previous.tabId && sender.frameId === previous.frameId)
    || (sender.tab.openerTabId === previous.tabId && sender.frameId === 0);
}

function isA18BootstrapCandidateV0351(tab) {
  if (!Number.isInteger(tab?.id) || tab.status !== "complete" || tab.pendingUrl) return false;
  if (marketCoordinatorA18UrlV0349(tab.url)) return true;
  return ["https://a.shopling.co.kr/", "https://kt.shopling.co.kr/"].includes(tab.url);
}

function bootstrapExistingA18V0351() {
  if (a18BootstrapOperationV0351) return a18BootstrapOperationV0351;
  a18BootstrapOperationV0351 = (async () => {
    const meta = await getWorkerMeta();
    const owned = new Set(assignmentArray(meta).flatMap((row) => row.tabIds || []));
    const tabs = await marketAutoQueryTabs({ url: [
      "https://a.shopling.co.kr/prodlinkage/goods_mallRegLst.phtml*",
      "https://kt.shopling.co.kr/prodlinkage/goods_mallRegLst.phtml*",
      "https://a.shopling.co.kr/",
      "https://kt.shopling.co.kr/",
    ] });
    const tab = tabs.filter((row) => !owned.has(row.id) && isA18BootstrapCandidateV0351(row))
      .sort((a, b) => Number(marketCoordinatorA18UrlV0349(b.url)) - Number(marketCoordinatorA18UrlV0349(a.url))
        || a.id - b.id)[0];
    if (!tab) return null;
    if (a18BootstrapDocumentV0351?.id === tab.id && a18BootstrapDocumentV0351.url === tab.url) return tab;
    try {
      if (!marketCoordinatorA18UrlV0349(tab.url)) {
        const [shell] = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] },
          func: () => location.pathname === "/" && Array.from(document.links).some((link) =>
            link.textContent.trim() === "로그아웃"),
        });
        if (shell?.result !== true) return null;
      }
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["recovery.mjs", "content-group-canary.mjs"],
      });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [0] },
        files: ["shopling-market-auto-agent.mjs"],
      });
      a18BootstrapDocumentV0351 = { id: tab.id, url: tab.url };
      return tab;
    } catch {
      return null;
    }
  })().finally(() => { a18BootstrapOperationV0351 = null; });
  return a18BootstrapOperationV0351;
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (a18BootstrapDocumentV0351?.id === tabId && (change.status === "loading" || change.url)) {
    a18BootstrapDocumentV0351 = null;
  }
});

async function allowA18AutoAgentV0351(sender) {
  if (sender?.frameId !== 0 || !Number.isInteger(sender?.tab?.id)
    || !isAdminControlUrl(sender.tab.url)) return { ok: false };
  const control = await bootstrapExistingA18V0351();
  if (control) return { ok: control.id === sender.tab.id };
  if (a18AgentOwnerV0351?.expiresAt > Date.now() && a18AgentOwnerV0351.tabId !== sender.tab.id) return { ok: false };
  a18AgentOwnerV0351 = { tabId: sender.tab.id, expiresAt: Date.now() + 12000 };
  return { ok: true };
}

function reserveA18StepV0351(message, sender) {
  const operation = a18StepMutationV0351.then(async () => {
    const step = message.step;
    const stopKey = "commerceOsShoplingStopV0343";
    if ((await chrome.storage.local.get(stopKey))[stopKey]) return { ok: false };
    const pathname = {
      register: "/prodlinkage/goods_mallRegLst.phtml",
      choose: "/prodlinkage/goods_mallReg_idChoice.phtml",
      submit: "/prodlinkage/goods_mallReg_preProdChoice.phtml",
    }[step];
    if (!pathname || !Number.isInteger(sender?.frameId) || !sender?.documentId) return { ok: false };
    let url;
    try { url = new URL(sender.url); } catch { return { ok: false }; }
    if (url.protocol !== "https:" || !["a.shopling.co.kr", "kt.shopling.co.kr"].includes(url.hostname)
      || url.pathname.toLowerCase() !== pathname.toLowerCase()) return { ok: false };
    const meta = await getWorkerMeta();
    const assignment = findAssignment(meta, sender, false);
    if (!assignment || meta?.runId !== message.runId || assignment.goodsKey !== message.goodsKey
      || assignment.status !== "active" || !assignment.tabIds.includes(sender.tab.id)) return { ok: false };
    if (step === "register" && sender.tab.id !== assignment.rootTabId) return { ok: false };

    const key = "commerceOsShoplingA18StepsV0351:" + message.runId + ":" + message.goodsKey;
    const previous = (await chrome.storage.local.get(key))[key] || {};
    if (previous[step] || (step !== "register" && previous.register?.serverArmed !== true)
      || (step === "choose" && !isNextA18DocumentV0351(sender, previous.register))
      || (step === "submit" && !isNextA18DocumentV0351(sender, previous.choose))) return { ok: false };
    const reservation = {
      tabId: sender.tab.id, frameId: sender.frameId, documentId: sender.documentId, reservedAt: Date.now(),
    };
    await chrome.storage.local.set({ [key]: { ...previous, [step]: reservation } });
    if (step === "register") {
      // Protect the original popup boundary even if this Chrome profile disappears.
      const armed = await api({ action: "arm-submit", runId: message.runId, goodsKey: message.goodsKey });
      if (armed?.ok !== true || armed.armed !== true) return { ok: false };
      await chrome.storage.local.set({ [key]: { ...previous, register: { ...reservation, serverArmed: true } } });
    }
    return { ok: !(await chrome.storage.local.get(stopKey))[stopKey] };
  });
  a18StepMutationV0351 = operation.catch(() => null);
  return operation;
}

function serialA18RunKeyV0351(runId) {
  return "commerceOsShoplingSerialA18RunV0351:" + runId;
}

async function isSerialA18RunV0351(runId) {
  const key = serialA18RunKeyV0351(runId);
  return Boolean((await chrome.storage.local.get(key))[key]);
}

// The admin home can host A18 in a child frame. Only that live document
// may use the lease. Never navigate the user's tab or choose among matches.
async function liveA18OwnerV0351(sender) {
  if (sender?.frameId === 0) return /^https:\/\//.test(sender.tab?.url) && marketCoordinatorA18UrlV0349(sender.tab.url);
  if (!Number.isInteger(sender?.frameId) || sender.frameId <= 0 || !sender.documentId
    || !Number.isInteger(sender.tab?.id) || !/^https:\/\//.test(sender.tab.url)
    || !isAdminControlUrl(sender.tab.url) || !/^https:\/\//.test(sender.url)
    || !marketCoordinatorA18UrlV0349(sender.url)) return false;
  try {
    const parent = new URL(sender.tab.url);
    if (parent.origin !== new URL(sender.url).origin || parent.port || parent.username || parent.password) return false;
    const frames = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, allFrames: true },
      func: () => {
        if (location.pathname !== "/prodlinkage/goods_mallRegLst.phtml") return "";
        const body = document.body?.innerText || "";
        return /쇼핑몰\s*상품등록/.test(body) && /쇼핑몰\s*미등록\s*검색/.test(body) ? location.href : "";
      },
    });
    const hits = frames.filter(row => row.result && marketCoordinatorA18UrlV0349(row.result));
    return hits.length === 1 && hits[0].frameId === sender.frameId
      && hits[0].documentId === sender.documentId && hits[0].result === sender.url;
  } catch {
    return false;
  }
}

async function verifyA18WorkerStartV0351(runId, task, sender) {
  if (!(await liveA18OwnerV0351(sender))) return false;
  const key = serialA18RunKeyV0351(runId);
  const stopKey = "commerceOsShoplingStopV0343";
  const storage = await chrome.storage.local.get([
    MARKET_COORDINATOR_QUEUE_KEY_V0349, MARKET_COORDINATOR_LEASE_KEY_V0349, stopKey, key, A18_PILOT_KEY_V0351,
  ]);
  const queue = storage[MARKET_COORDINATOR_QUEUE_KEY_V0349];
  const lease = storage[MARKET_COORDINATOR_LEASE_KEY_V0349];
  const reserved = queue?.serialA18V0351?.task;
  const receipt = storage[key] || {};
  const pilot = storage[A18_PILOT_KEY_V0351];
  const isPilot = pilot?.status === "armed" && pilot.runId === runId;
  if (!isPilot && pilot?.status !== "automatic") return false;
  if (storage[stopKey] || queue?.status !== "running" || queue.batchRunId !== runId
    || reserved?.goodsKey !== task.goodsKey || reserved?.claimEpoch !== task.claimEpoch
    || reserved?.ptnGoodsCd !== task.ptnGoodsCd || !task.claimEpoch || receipt[task.goodsKey]
    || !lease || lease.tabId !== sender?.tab?.id || lease.frameId !== sender?.frameId
    || lease.scope !== "queue:" + queue.startedAt || lease.expiresAt <= Date.now()) return false;
  const writes = { [key]: { ...receipt, [task.goodsKey]: { at: Date.now() } } };
  if (isPilot) writes[A18_PILOT_KEY_V0351] = { ...pilot, status: "running", goodsKey: task.goodsKey };
  await chrome.storage.local.set(writes);
  return true;
}

async function reportOriginalA18ResultV0351(message, sender) {
  const { runId, goodsKey } = message;
  const key = "commerceOsShoplingA18StepsV0351:" + runId + ":" + goodsKey;
  const steps = (await chrome.storage.local.get(key))[key];
  if (!isShoplingResultUrl(sender?.url) || !sender.documentId || !isNextA18DocumentV0351(sender, steps?.submit)) {
    return { ok: false, error: "original_result_tab_required" };
  }
  await chrome.storage.local.set({ [key]: { ...steps, result: {
    tabId: sender.tab.id, frameId: sender.frameId, documentId: sender.documentId,
  } } });
  return api({
    action: "report", runId, goodsKey, outcome: "sent",
    reasonCode: text(message.reasonCode), message: text(message.message),
  });
}
