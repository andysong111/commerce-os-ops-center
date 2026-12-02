const VERSION = "0.2.0";
const PLAN_URL = "https://commerce-os-ops-center.vercel.app/api/shopling-a21-price-option-resend/plan";
const STATE_KEY = "commerceOsShoplingA21PriceOptionResendV020";
const MAX_SEARCH_CODES = 200;
const MAX_VISIBLE_RESULTS = 500;
const SHOPLING_ORIGIN = "https://a.shopling.co.kr/";
const TARGET_POPUP_PATH = "/prodlinkage/goods_mallMdfy_trsmt.phtml";
const FRAME_WAIT_MS = 45_000;
const RESULT_WAIT_MS = 180_000;
const RETRY_MS = 350;
const MODES = ["PRICE", "OPTION"];

const now = () => Date.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const uid = (prefix = "id") => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const isShopling = isShoplingNavigationUrl;
const isTargetPopup = (url) => {
  try {
    const parsed = new URL(String(url || ""));
    return isShopling(parsed.href) && parsed.pathname.toLowerCase() === TARGET_POPUP_PATH.toLowerCase();
  } catch {
    return false;
  }
};

async function loadState() {
  const stored = await chrome.storage.local.get(STATE_KEY);
  return stored[STATE_KEY] || null;
}

async function saveState(state) {
  state.updatedAt = now();
  await chrome.storage.local.set({ [STATE_KEY]: state });
  return state;
}

function publicState(state) {
  if (!state) return { version: VERSION, state: "IDLE", jobs: [] };
  return {
    version: VERSION,
    runId: state.runId,
    state: state.state,
    testMode: Boolean(state.testMode),
    fingerprint: state.fingerprint,
    goodsKeyCount: state.goodsKeyCount,
    fullGoodsKeyCount: state.fullGoodsKeyCount,
    mallCheckCount: state.mallCheckCount,
    batchCount: state.batches?.length || 0,
    jobs: (state.jobs || []).map((job) => ({
      id: job.id,
      batchId: job.batchId,
      batchIndex: job.batchIndex,
      mode: job.mode,
      goodsKeyCount: job.goodsKeys.length,
      status: job.status,
      stage: job.stage,
      selectedRowCount: job.selectedRowCount || 0,
      totalResultCount: job.totalResultCount || 0,
      message: job.message || "",
      error: job.error || "",
    })),
    startedAt: state.startedAt,
    updatedAt: state.updatedAt,
  };
}

async function fetchPlan() {
  const response = await fetch(PLAN_URL, { cache: "no-store" });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) throw new Error(body?.message || body?.error || `Commerce OS plan fetch failed (${response.status})`);
  if (body.readback?.state !== "VERIFIED"
      || Number(body.readback?.mallMismatchCount || 0) !== 0
      || Number(body.readback?.mallMissingCount || 0) !== 0
      || Number(body.readback?.mallMatchCount || 0) !== Number(body.readback?.mallCheckCount || 0)) {
    throw new Error("Shopling 쇼핑몰별 판매가 재조회가 100% 일치 상태가 아니어서 수정전송을 차단했습니다.");
  }
  if (!Array.isArray(body.rows) || !body.rows.length) throw new Error("수정전송 대상 GOODSKEY가 없습니다.");
  return body;
}

function buildBatches(rows) {
  const batches = [];
  for (let i = 0; i < rows.length; i += MAX_SEARCH_CODES) {
    batches.push({ id: uid("batch"), index: batches.length + 1, goodsKeys: rows.slice(i, i + MAX_SEARCH_CODES).map((row) => String(row.goodsKey)) });
  }
  return batches;
}

function addJobs(state, batch) {
  for (const mode of MODES) {
    state.jobs.push({
      id: uid(`job-${mode.toLowerCase()}`),
      batchId: batch.id,
      batchIndex: batch.index,
      mode,
      goodsKeys: [...batch.goodsKeys],
      status: "QUEUED",
      stage: "OPENING",
      workerWindowId: null,
      workerTabId: null,
      workerFrameId: null,
      popupWindowId: null,
      popupTabId: null,
      popupFrameId: null,
      selectedRowCount: 0,
      totalResultCount: 0,
      message: "대기 중",
      error: "",
      createdAt: now(),
      updatedAt: now(),
    });
  }
}

function rebuildIndexes(state) {
  state.batches.forEach((batch, index) => { batch.index = index + 1; });
  for (const job of state.jobs) {
    const batch = state.batches.find((item) => item.id === job.batchId);
    if (batch) job.batchIndex = batch.index;
  }
}

async function baselinePopupTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((tab) => Number.isInteger(tab.id) && isTargetPopup(tab.url)).map((tab) => tab.id);
}

async function startRun(sourceTabId, testMode = false) {
  if (!Number.isInteger(sourceTabId)) throw new Error("현재 Shopling 탭을 확인하지 못했습니다.");
  const sourceTab = await chrome.tabs.get(sourceTabId);
  if (!isShopling(sourceTab?.url)) throw new Error("Shopling 로그인 탭(A18/A21)에서 실행해주세요.");
  const plan = await fetchPlan();
  const rows = testMode ? plan.rows.slice(0, 1) : plan.rows;
  const batches = buildBatches(rows);
  const state = {
    version: VERSION,
    runId: uid("run"),
    state: "RUNNING",
    testMode: Boolean(testMode),
    fingerprint: plan.proposalFingerprint,
    goodsKeyCount: rows.length,
    fullGoodsKeyCount: plan.goodsKeyCount,
    mallCheckCount: plan.readback?.mallCheckCount || 0,
    sourceUrl: sourceTab.url || SHOPLING_ORIGIN,
    baselinePopupTabIds: await baselinePopupTabs(),
    batches,
    jobs: [],
    stopped: false,
    startedAt: now(),
    updatedAt: now(),
  };
  for (const batch of batches) addJobs(state, batch);
  await saveState(state);
  await pump();
  return publicState(await loadState());
}

async function executeAllFrames(tabId, func, args = []) {
  try {
    return await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
  } catch {
    return [];
  }
}

async function identifyFrames(tabId) {
  return executeAllFrames(tabId, () => {
    const norm = (value) => String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
    const text = norm(document.body?.innerText || document.body?.textContent || "");
    const path = String(location.pathname || "").toLowerCase();
    const resultEvidence = /성공건수|실패건수|성공여부|수정\s*전송\s*결과|상품\s*등록\s*전송\s*결과|정상적으로.*처리/i.test(text);
    let role = "OTHER";
    if (resultEvidence) role = "A21_RESULT";
    else if (path === "/prodlinkage/goods_mallmdfy_trsmt.phtml" || /상품수정\s*송신/i.test(text) && /일반내용수정/i.test(text)) role = "A21_POPUP";
    else if (/쇼핑몰상품수정/i.test(text) && /상품\s*수정전송/i.test(text) && /검색항목/i.test(text)) role = "A21_LIST";
    return { role, href: location.href, resultEvidence, text: text.slice(0, 1000) };
  });
}

function frameFor(results, role) {
  const row = (results || []).find((item) => item?.result?.role === role);
  return row ? row.frameId : null;
}

async function clickA21Menu(tabId) {
  const rows = await executeAllFrames(tabId, () => {
    const norm = (value) => String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
    const nodes = [...document.querySelectorAll('a,button,input[type="button"],input[type="submit"],input[type="image"],[onclick]')];
    const target = nodes.find((node) => {
      const text = norm(node instanceof HTMLInputElement ? `${node.value || ""} ${node.title || ""}` : `${node.textContent || ""} ${node.getAttribute("title") || ""}`);
      return /쇼핑몰상품수정/.test(text) || (/\[?21\]?/.test(text) && /상품수정/.test(text));
    });
    if (!target) return false;
    target.click();
    return true;
  });
  return rows.some((row) => row?.result === true);
}

async function waitForListFrame(tabId) {
  const deadline = now() + FRAME_WAIT_MS;
  let clicked = false;
  while (now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error("A21 작업창이 닫혔습니다.");
    const frames = await identifyFrames(tabId);
    const frameId = frameFor(frames, "A21_LIST");
    if (Number.isInteger(frameId)) return frameId;
    if (!clicked && isShopling(tab.url)) clicked = await clickA21Menu(tabId);
    await sleep(clicked ? 550 : RETRY_MS);
  }
  throw new Error("A18/A21 화면에서 [21] 쇼핑몰상품수정으로 자동 진입하지 못했습니다.");
}

async function sendToFrame(tabId, frameId, message, file) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const probe = await chrome.tabs.sendMessage(tabId, { type: "A21_IDENTIFY" }, Number.isInteger(frameId) ? { frameId } : undefined).catch(() => null);
      if (!probe?.ok || (file === "content-a21-v0522.js" && probe.version !== "0.5.27")) {
        await chrome.scripting.executeScript({
          target: Number.isInteger(frameId) ? { tabId, frameIds: [frameId] } : { tabId },
          files: [file],
        });
        await sleep(120);
      }
      return await chrome.tabs.sendMessage(tabId, message, Number.isInteger(frameId) ? { frameId } : undefined);
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`content script unavailable: ${file}`);
}

async function launchJob(state, job) {
  const created = await chrome.windows.create({
    url: state.sourceUrl || SHOPLING_ORIGIN,
    type: "popup",
    width: 1420,
    height: 900,
    focused: false,
  });
  const tab = created.tabs?.[0];
  if (!tab?.id) throw new Error("A21 작업창을 만들지 못했습니다.");
  job.workerWindowId = created.id;
  job.workerTabId = tab.id;
  job.workerStartUrl = state.sourceUrl || SHOPLING_ORIGIN;
  job.status = "RUNNING";
  job.stage = "A21_BOOTSTRAP";
  job.message = `${job.mode === "PRICE" ? "판매가" : "옵션"} 작업창 준비 중`;
  job.updatedAt = now();
  await saveState(state);
  setTimeout(() => void assignWorker(job.id), 100);
}

// Chrome delivers frame navigation, popup creation and content messages independently.
let assignmentWrites = Promise.resolve();
function withAssignmentState(action) {
  const next = assignmentWrites.then(action);
  assignmentWrites = next.catch(() => {});
  return next;
}
const assigningWorkers = new Set();
const listStages = ["OPENING", "A21_BOOTSTRAP", "SEARCH_CONFIG", "SEARCH_SUBMITTED"];
async function assignWorker(jobId) {
  if (assigningWorkers.has(jobId)) return;
  assigningWorkers.add(jobId);
  try {
    const state = await loadState();
    const job = state?.jobs.find(item => item.id === jobId);
    if (state?.state !== "RUNNING" || job?.status !== "RUNNING" || !listStages.includes(job.stage)) return;
    const frameId = await waitForListFrame(job.workerTabId);
    const assignment = await withAssignmentState(async () => {
      const latest = await loadState();
      const current = latest?.jobs.find(item => item.id === jobId);
      if (latest?.state !== "RUNNING" || current?.status !== "RUNNING" || current.workerTabId !== job.workerTabId ||
          !listStages.includes(current.stage) || current.submitStarted || Number.isInteger(current.popupTabId)) return;
      const stage = current.stage === "SEARCH_SUBMITTED" ? current.stage : "SEARCH_CONFIG";
      if (current.workerFrameId !== frameId || stage !== current.stage) {
        current.workerFrameId = frameId;
        current.stage = stage;
        current.updatedAt = now();
        await saveState(latest);
      }
      return { type: "A21_LIST_ASSIGNMENT", runId: latest.runId, jobId, mode: current.mode, goodsKeys: current.goodsKeys, stage };
    });
    if (assignment) await sendToFrame(job.workerTabId, frameId, assignment, "content-a21.js");
  } catch (error) {
    await withAssignmentState(async () => {
      const latest = await loadState();
      const current = latest?.jobs.find(item => item.id === jobId);
      if (current?.status === "RUNNING" && listStages.includes(current.stage))
        await failJob(jobId, "V020_WORKER_FAILED", error instanceof Error ? error.message : String(error));
    });
  } finally {
    assigningWorkers.delete(jobId);
  }
}

async function newPopupCandidates(state, job) {
  const tabs = await chrome.tabs.query({});
  const baseline = new Set(state.baselinePopupTabIds || []);
  const claimed = new Set(state.jobs.map((item) => item.popupTabId).filter(Number.isInteger));
  const exact = tabs.filter((tab) => Number.isInteger(tab.id) && isTargetPopup(tab.url) && !baseline.has(tab.id) && !claimed.has(tab.id));
  const opener = exact.filter((tab) => tab.openerTabId === job.workerTabId);
  if (job.monthlySubmitOnly) return opener;
  return opener.length ? opener : exact;
}

const bindingPopups = new Set();
async function bindPopup(jobId) {
  if (bindingPopups.has(jobId)) return;
  bindingPopups.add(jobId);
  try {
    await bindOriginalPopup(jobId);
  } finally {
    bindingPopups.delete(jobId);
  }
}

async function bindOriginalPopup(jobId) {
  const deadline = now() + FRAME_WAIT_MS;
  while (now() < deadline) {
    const state = await loadState();
    const job = state?.jobs?.find((item) => item.id === jobId);
    if (!state || state.state !== "RUNNING" || !job || job.status !== "RUNNING") return;
    if (job.monthlySubmitOnly && (job.submitStarted || !["POPUP_OPENING", "POPUP_CONFIG"].includes(job.stage))) return;
    let tab = Number.isInteger(job.popupTabId) ? await chrome.tabs.get(job.popupTabId).catch(() => null) : null;
    if (!tab) {
      const candidates = await newPopupCandidates(state, job);
      if (candidates.length === 1) tab = candidates[0];
      else if (candidates.length > 1) {
        await failJob(job.id, "V020_POPUP_AMBIGUOUS", `새 상품수정 송신창이 ${candidates.length}개라 안전하게 연결하지 못했습니다.`);
        return;
      }
    }
    if (tab?.id && isTargetPopup(tab.url)) {
      const assignment = await withAssignmentState(async () => {
        const latest = await loadState();
        const current = latest?.jobs?.find((item) => item.id === jobId);
        if (!latest || !current || current.status !== "RUNNING") return;
        if (current.monthlySubmitOnly && (current.submitStarted || !["POPUP_OPENING", "POPUP_CONFIG"].includes(current.stage))) return;
        if (Number.isInteger(current.popupTabId) && current.popupTabId !== tab.id) return;
        current.popupTabId = tab.id;
        current.popupWindowId = tab.windowId;
        current.popupFrameId = 0;
        current.stage = "POPUP_CONFIG";
        current.message = `${current.mode === "PRICE" ? "판매가" : "옵션"} 송신창 연결 완료 · 실제 form 설정 중`;
        await saveState(latest);
        return {
          type: "A21_POPUP_ASSIGNMENT",
          runId: latest.runId,
          jobId: current.id,
          mode: current.mode,
          mallPriceSource: current.mallPriceSource, selectedJoinIds: current.selectedJoinIds,
        };
      });
      if (!assignment) return;
      try {
        await sendToFrame(tab.id, 0, assignment, "content-a21-v0522.js");
      } catch (error) {
        if ((await loadState())?.jobs.find(row => row.id === jobId)?.stage === "POPUP_CONFIG") await failJob(jobId, "V020_POPUP_CONTENT", error instanceof Error ? error.message : String(error));
      }
      return;
    }
    await sleep(RETRY_MS);
  }
  await withAssignmentState(async () => {
    const current = (await loadState())?.jobs.find(row => row.id === jobId);
    if (current?.status === "RUNNING" && ["POPUP_OPENING", "POPUP_CONFIG"].includes(current.stage) && !current.submitStarted)
      await failJob(jobId, "V020_POPUP_TIMEOUT", "원래 상품수정 송신창을 확인할 수 없습니다.");
  });
}

// Recover the pre-0.5.25 race only on the untouched, original document.
// Two independent native forms must identify the same selected marketplace rows.
function originalListSelection(jobId, runId, mode, goodsKey) {
  const prefix = "commerce-os-a21-v016:";
  if (!window.name.startsWith(prefix)) return null;
  const marker = JSON.parse(decodeURIComponent(window.name.slice(prefix.length)));
  if (marker.jobId !== jobId || marker.runId !== runId || marker.mode !== mode) return null;
  const rows = [...document.querySelectorAll('tr')].map(row => ({ row, box: row.querySelector(':scope > td input[type="checkbox"]:checked') }))
    .filter(({row, box}) => box && row.innerText.split(/\D+/).includes(goodsKey));
  const check = [...document.querySelectorAll('input[type="checkbox"]:checked')].filter(box => box.name === rows[0]?.box.name);
  if (!rows.length || check.length !== rows.length) return null;
  const controls = [...document.querySelectorAll('select[name="tsmt_sale_price_tp"]')].filter(select => select.checkVisibility());
  if (controls.length !== 1 || controls[0].multiple || controls[0].matches(":disabled")) return null;
  const candidates = [...controls[0].options].filter(option => /^쇼핑몰별판매가(?:$|[（(])/.test(option.textContent.replace(/\s/g, "")));
  const source = controls[0].selectedOptions[0];
  if (!source || candidates.length !== 1 || candidates[0] !== source || source.value !== "E" ||
      source.matches(":disabled") || source.closest("[hidden], optgroup:disabled")) return null;
  return { ids: rows.map(({box}) => box.value).sort(), source: source.value };
}
function untouchedPopupSelection() {
  const selected = name => document.querySelector('input[name="' + name + '"]:checked')?.value;
  if (performance.getEntriesByType("navigation")[0]?.type !== "navigate" ||
      !document.getElementById("commerce-os-a21-v024-status")?.innerText.includes("popup_claim_not_unique") ||
      selected("modify_tp") !== "goods_normal" || selected("trsmt_env_mody_price") !== "") return null;
  const sources = [...document.querySelectorAll('input[name="tsmt_sale_price_tp"]')];
  if (!sources.length || sources.some(source => source.value !== "E")) return null;
  return { ids: [...document.getElementsByName("prod_join_chk[]")].map(node => node.value).sort(), source: "E" };
}
const wakingRuns = new Set();
async function wakeReceiptPopup() {
  const state = await loadState();
  if (!state?.monthlySubmitOnly || state.state !== "RUNNING" || state.stopped || wakingRuns.has(state.runId)) return;
  const job = state.jobs.find(item => item.status === "RUNNING");
  if (!job || now() - job.updatedAt < 12_000) return;
  wakingRuns.add(state.runId);
  try {
    if (job.submitStarted || job.submitReceipt) {
      if (job.stage === "RESULT_WAIT" || now() - job.submitStartedAt > 30_000) void monitorResult(job.id);
      return;
    }
    if (["POPUP_OPENING", "POPUP_CONFIG"].includes(job.stage)) { void bindPopup(job.id); return; }
    if (!listStages.includes(job.stage)) return;
    const candidates = await newPopupCandidates(state, job);
    if (!candidates.length) {
      if (job.searchJournalVersion === 25 && job.stage === "SEARCH_SUBMITTED" && now() - job.updatedAt > 60_000 &&
          !job.searchRecoveryCount && Number.isInteger(job.workerFrameId)) {
        const recovered = await withAssignmentState(async () => {
          const latest = await loadState();
          const current = latest?.jobs.find(row => row.id === job.id);
          if (latest?.state !== "RUNNING" || current?.status !== "RUNNING" || current.stage !== "SEARCH_SUBMITTED" ||
              current.submitStarted || current.submitReceipt || current.popupTabId != null || current.searchRecoveryCount) return false;
          current.searchRecoveryCount = 1;
          current.stage = "SEARCH_CONFIG";
          current.updatedAt = now();
          await saveState(latest);
          return true;
        });
        if (recovered) {
          // Reload only the extension-owned search worker. A popup opening requires a later journal entry.
          await chrome.tabs.reload(job.workerTabId).catch(() => {});
          void assignWorker(job.id);
        }
        return;
      }
      if (job.stage === "SEARCH_SUBMITTED" && now() - job.updatedAt > 120_000) {
        // Missing tab or detached original document: its last known stage is not a new-click permit.
        await withAssignmentState(async () => {
          const current = (await loadState())?.jobs.find(item => item.id === job.id);
          if (current?.stage === "SEARCH_SUBMITTED" && current.status === "RUNNING" && !current.submitStarted)
            await failJob(job.id, "MONTHLY_PRICE_SEARCH_RECEIPT_TIMEOUT", "원래 검색 결과를 확인할 수 없어 이 상품을 보류했습니다.");
        });
        return;
      }
      void assignWorker(job.id);
      return;
    }
    const popup = candidates[0];
    let matched = false;
    if (candidates.length === 1 && job.stage === "SEARCH_SUBMITTED" && job.goodsKeys.length === 1 && Number.isInteger(job.workerFrameId)) {
      const [list, form] = await Promise.all([
        chrome.scripting.executeScript({ target: { tabId: job.workerTabId, frameIds: [job.workerFrameId] },
          func: originalListSelection, args: [job.id, state.runId, job.mode, String(job.goodsKeys[0])] }),
        chrome.scripting.executeScript({ target: { tabId: popup.id, frameIds: [0] }, func: untouchedPopupSelection }),
      ]);
      const src = list[0]?.result, dst = form[0]?.result;
      if (src?.ids.length && src.source === dst?.source && new Set(src.ids).size === src.ids.length &&
          src.ids.every(id => typeof id === "string" && id.length > 0 && id.length <= 256 && id !== "on") && JSON.stringify(src.ids) === JSON.stringify(dst.ids)) {
        matched = await withAssignmentState(async () => {
          const latest = await loadState();
          const current = latest?.jobs.find(item => item.id === job.id);
          if (latest?.runId !== state.runId || latest.state !== "RUNNING" || current?.status !== "RUNNING" ||
              current.stage !== "SEARCH_SUBMITTED" || current.submitStarted || current.submitReceipt || current.popupTabId != null) return false;
          Object.assign(current, { stage: "POPUP_OPENING", popupTabId: popup.id, popupWindowId: popup.windowId,
            selectedJoinIds: src.ids, selectedRowCount: src.ids.length, totalResultCount: src.ids.length, mallPriceSource: src.source, updatedAt: now() });
          await saveState(latest);
          return true;
        });
      }
    }
    if (matched) void bindPopup(job.id);
    else if (now() - job.updatedAt > FRAME_WAIT_MS) {
      await withAssignmentState(async () => {
        const current = (await loadState())?.jobs.find(item => item.id === job.id);
        if (current?.status === "RUNNING" && listStages.includes(current.stage) && !current.submitStarted && current.popupTabId == null)
          await failJob(job.id, "MONTHLY_PRICE_ORIGINAL_POPUP_UNCONFIRMED", "원래 송신창의 상품과 선택 행을 확인할 수 없어 중복 송신을 보류했습니다.");
      });
    }
  } finally { wakingRuns.delete(state.runId); }
}

async function inspectResult(tabId) {
  const rows = await executeAllFrames(tabId, () => {
    const text = String(document.body?.innerText || document.body?.textContent || "").normalize("NFKC").replace(/\s+/g, " ").trim();
    const successMatch = text.match(/성공건수\s*[:：]?\s*([\d,]+)/i);
    const failMatch = text.match(/실패건수\s*[:：]?\s*([\d,]+)/i);
    const success = successMatch ? Number(successMatch[1].replace(/,/g, "")) : 0;
    const failure = failMatch ? Number(failMatch[1].replace(/,/g, "")) : 0;
    return {
      success,
      failure,
      failed: failure > 0 || /성공여부\s*[:：]?\s*실패/i.test(text),
      succeeded: success > 0 || /성공여부\s*[:：]?\s*성공/i.test(text) || /정상적으로.*처리/i.test(text),
      text: text.slice(0, 1200),
    };
  });
  return rows.map((row) => row?.result).filter(Boolean);
}

async function monitorResult(jobId) {
  const deadline = now() + RESULT_WAIT_MS;
  while (now() < deadline) {
    const state = await loadState();
    const job = state?.jobs?.find((item) => item.id === jobId);
    if (!state || !job || job.status !== "RUNNING" || !Number.isInteger(job.popupTabId)) return;
    if (job.monthlySubmitOnly) {
      if (job.stage === "SUBMIT_CLICKED" && now() - job.submitStartedAt >= 30_000) {
        await withAssignmentState(async () => {
          const latest = (await loadState())?.jobs.find(item => item.id === job.id);
          if (latest?.status === "RUNNING" && latest.stage === "SUBMIT_CLICKED" && !latest.submitReceipt)
            await failJob(job.id, "MONTHLY_PRICE_SUBMIT_RECEIPT_REQUIRED", "송신 시도 후 원래 팝업의 접수 응답을 확인할 수 없습니다.");
        });
      }
      return; // The footer watcher owns completion, including popup-to-result navigation.
    }
    const tab = await chrome.tabs.get(job.popupTabId).catch(() => null);
    if (!tab) {
      await failJob(job.id, "V020_RESULT_WINDOW_CLOSED", "결과 확인 전에 송신창이 닫혀 성공 처리하지 않았습니다.");
      return;
    }
    const results = await inspectResult(tab.id);
    const failed = results.find((row) => row.failed);
    if (failed) {
      await failJob(job.id, "V020_RESULT_FAILURE", `Shopling 수정전송 실패 ${failed.failure || 1}건`);
      return;
    }
    const succeeded = results.find((row) => row.succeeded);
    if (succeeded) {
      await completeJob(job.id, `${job.mode === "PRICE" ? "판매가" : "옵션"} 수정전송 성공 확인${succeeded.success ? ` · ${succeeded.success}건` : ""}`);
      return;
    }
    await sleep(750);
  }
  await failJob(jobId, "V020_RESULT_TIMEOUT", "상품수정 송신 후 결과를 180초 동안 확인하지 못했습니다.");
}

function isManagedPricePage(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && /(^|\.)shopling\.co\.kr$/i.test(url.hostname);
  } catch { return false; }
}

async function closeManaged(job) {
  const receipt = job.submitReceipt;
  if ((job.submitStarted || receipt?.submitInvoked) && job.status !== "SUCCEEDED" &&
      !receipt?.footerConfirmed && !job.monthlyOutcomeEvidence?.summaryFound) return;
  const tabs = await chrome.tabs.query({}).catch(() => []);
  const worker = tabs.find(tab => tab.id === job.workerTabId && tab.windowId === job.workerWindowId);
  const popup = tabs.find(tab => tab.id === job.popupTabId && tab.windowId === job.popupWindowId &&
    tab.openerTabId === job.workerTabId);
  const result = tabs.find(tab => tab.id === job.resultTabId && tab.openerTabId === job.popupTabId);
  const owned = [result, popup, worker].filter(Boolean);
  for (const tab of owned) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current || current.pendingUrl || current.windowId !== tab.windowId || current.url !== tab.url ||
        !isManagedPricePage(current.url)) continue;
    if (tab === worker && current.url !== job.workerStartUrl && !isA21ListNavigationUrl(current.url)) continue;
    if (tab === popup && !isTargetPopup(current.url) && current.url !== job.confirmedResultUrl) continue;
    if (tab === result && current.url !== job.confirmedResultUrl) continue;
    const children = await chrome.tabs.query({}).catch(() => null);
    if (!children || children.some(child => child.openerTabId === tab.id)) continue;
    await chrome.tabs.remove(tab.id).catch(() => null);
  }
}

async function completeJob(jobId, message) {
  const state = await loadState();
  const job = state?.jobs?.find((item) => item.id === jobId);
  if (!state || !job || job.status !== "RUNNING") return;
  job.status = "SUCCEEDED";
  job.stage = "DONE";
  job.message = message || "수정전송 성공 확인";
  job.error = "";
  job.updatedAt = now();
  await saveState(state);
  await closeManaged(job);
  await finalizeOrPump();
}

async function failJob(jobId, code, message) {
  const state = await loadState();
  const job = state?.jobs?.find((item) => item.id === jobId);
  if (!state || !job || ["FAILED", "SUCCEEDED", "SUPERSEDED", "STOPPED"].includes(job.status)) return;
  job.status = "FAILED";
  job.stage = "FAILED";
  job.error = code || "V020_FAILED";
  job.message = message || "작업 실패";
  job.updatedAt = now();
  job.assignmentBusy = false;
  await saveState(state);
  await closeManaged(job);
  await finalizeOrPump();
}

async function splitBatch(jobId, totalResultCount) {
  const state = await loadState();
  const job = state?.jobs?.find((item) => item.id === jobId);
  if (!state || !job || state.state !== "RUNNING") return;
  const batch = state.batches.find((item) => item.id === job.batchId);
  if (!batch || batch.goodsKeys.length <= 1) {
    await failJob(jobId, "V020_TOO_MANY_ROWS", `1 GOODSKEY 결과가 ${totalResultCount}건으로 ${MAX_VISIBLE_RESULTS}건을 초과했습니다.`);
    return;
  }
  const related = state.jobs.filter((item) => item.batchId === batch.id && ["QUEUED", "RUNNING"].includes(item.status));
  for (const item of related) {
    item.status = "SUPERSEDED";
    item.stage = "SPLIT";
    item.message = `조회 ${totalResultCount}건 > ${MAX_VISIBLE_RESULTS}건 · 더 작은 묶음으로 자동 분할`;
    await closeManaged(item);
  }
  const mid = Math.ceil(batch.goodsKeys.length / 2);
  const left = { id: uid("batch"), goodsKeys: batch.goodsKeys.slice(0, mid) };
  const right = { id: uid("batch"), goodsKeys: batch.goodsKeys.slice(mid) };
  const index = state.batches.findIndex((item) => item.id === batch.id);
  state.batches.splice(index, 1, left, right);
  addJobs(state, left);
  addJobs(state, right);
  rebuildIndexes(state);
  await saveState(state);
  await pump();
}

async function finalizeOrPump() {
  const state = await loadState();
  if (!state) return;
  const active = state.jobs.some((job) => job.status === "RUNNING");
  const queued = state.jobs.some((job) => job.status === "QUEUED");
  if (!active && !queued) {
    const failed = state.jobs.some((job) => job.status === "FAILED");
    state.state = failed ? "PARTIAL_FAILURE" : "SUCCEEDED";
    await saveState(state);
    return;
  }
  await pump();
}

async function pump() {
  const state = await loadState();
  if (!state || state.state !== "RUNNING" || state.stopped) return;
  if (state.jobs.some((job) => job.status === "RUNNING")) return;
  const next = state.jobs.find((job) => job.status === "QUEUED");
  if (!next) return finalizeOrPump();
  try {
    await launchJob(state, next);
  } catch (error) {
    next.status = "FAILED";
    next.stage = "FAILED";
    next.error = "V020_WINDOW_CREATE";
    next.message = error instanceof Error ? error.message : String(error);
    await saveState(state);
    await finalizeOrPump();
  }
}

async function stopRun() {
  const state = await loadState();
  if (!state) return publicState(state);
  state.stopped = true;
  state.state = "STOPPED";
  for (const job of state.jobs) {
    if (["QUEUED", "RUNNING"].includes(job.status)) {
      job.status = "STOPPED";
      job.stage = "STOPPED";
      job.message = "사용자 안전중지";
      await closeManaged(job);
    }
  }
  await saveState(state);
  return publicState(state);
}

if (chrome.webNavigation?.onCreatedNavigationTarget) {
  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    void withAssignmentState(async () => {
      if (!Number.isInteger(details.tabId)) return;
      const tab = await chrome.tabs.get(details.tabId).catch(() => null);
      if (!isTargetPopup(details.url) && !isTargetPopup(tab?.url)) return;
      const state = await loadState();
      if (state?.state !== "RUNNING") return;
      const job = state.jobs.find(item => item.status === "RUNNING" && item.workerTabId === details.sourceTabId &&
        ["POPUP_OPENING", "POPUP_CONFIG"].includes(item.stage));
      if (!job || job.submitStarted || (Number.isInteger(job.popupTabId) && job.popupTabId !== details.tabId)) return;
      if (job.monthlySubmitOnly && Number.isInteger(details.sourceFrameId) && details.sourceFrameId !== job.workerFrameId) return;
      job.popupTabId = details.tabId;
      job.popupWindowId = tab?.windowId ?? null;
      await saveState(state);
      setTimeout(() => void bindPopup(job.id), 120);
    });
  });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "complete") return;
  void (async () => {
    const state = await loadState();
    if (!state || state.state !== "RUNNING") return;
    const worker = state.jobs.find((job) => job.status === "RUNNING" && job.workerTabId === tabId);
    if (worker) setTimeout(() => void assignWorker(worker.id), 120);
    const popup = state.jobs.find((job) => job.status === "RUNNING" && job.popupTabId === tabId);
    if (popup && ["POPUP_OPENING", "POPUP_CONFIG"].includes(popup.stage)) setTimeout(() => void bindPopup(popup.id), 120);
    if (popup && ["SUBMIT_CLICKED", "RESULT_WAIT"].includes(popup.stage)) setTimeout(() => void monitorResult(popup.id), 250);
  })();
});

function isShoplingNavigationUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return ["https://a.shopling.co.kr", "https://kt.shopling.co.kr"].includes(url.origin);
  } catch {
    return false;
  }
}

function isA21ListNavigationUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return isShopling(url.href)
      && url.pathname.toLowerCase() === "/prodlinkage/goods_prod_join_list.phtml";
  } catch {
    return false;
  }
}

async function resumeWorkerAfterShoplingNavigation(details) {
  if (!Number.isInteger(details?.tabId) || !isShoplingNavigationUrl(details?.url)) return;
  const state = await loadState();
  if (!state || state.state !== "RUNNING" || state.stopped) return;
  const worker = state.jobs.find((job) => job.workerTabId === details.tabId && job.status === "RUNNING");
  if (!worker) return;
  if (worker.stage === "SEARCH_SUBMITTED" && !isA21ListNavigationUrl(details.url)) return;
  await assignWorker(worker.id);
}

// Shopling keeps the top-level tab on `/` and POSTs A21 searches inside a child
// frame. tabs.onUpdated does not report that child-frame completion, so resume
// only after webNavigation confirms the new Shopling document is ready.
chrome.webNavigation?.onCompleted.addListener((details) => {
  void resumeWorkerAfterShoplingNavigation(details);
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") void chrome.storage.local.remove(STATE_KEY);
});

const submitPermitsInFlight = new Set();
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!String(message?.type || "").startsWith("A21_")) return false;
  const permitId = message.type === "A21_STAGE" && ["POPUP_OPENING", "SUBMIT_CLICKED"].includes(message.stage)
    ? `${message.jobId}:${message.stage}` : null;
  if (permitId && submitPermitsInFlight.has(permitId)) { sendResponse({ ok: false }); return false; }
  if (permitId) submitPermitsInFlight.add(permitId);
  const respond = async () => {
    try {
      if (message?.type === "A21_GET_PLAN") return sendResponse({ ok: true, plan: await fetchPlan() });
      if (message?.type === "A21_GET_STATE") return sendResponse({ ok: true, state: publicState(await loadState()) });
      if (message?.type === "A21_START") return sendResponse({ ok: true, state: await startRun(Number(message.sourceTabId), Boolean(message.testMode)) });
      if (message?.type === "A21_STOP") return sendResponse({ ok: true, state: await stopRun() });
      if (message?.type === "A21_STAGE") {
        const state = await loadState();
        const job = state?.jobs?.find((item) => item.id === String(message.jobId));
        if (state && job && job.status === "RUNNING") {
          if (job.monthlySubmitOnly && message.stage === "SEARCH_SUBMITTED" &&
              (job.stage !== "SEARCH_CONFIG" || sender.tab?.id !== job.workerTabId || sender.frameId !== job.workerFrameId)) return sendResponse({ ok: false });
          if (message.stage === "POPUP_OPENING") {
            if (sender.tab?.id !== job.workerTabId || sender.frameId !== job.workerFrameId ||
                job.stage !== "SEARCH_SUBMITTED" || Number.isInteger(job.popupTabId)) return sendResponse({ ok: false });
            // Even a legacy journal rolled back to SEARCH_SUBMITTED cannot authorize a second popup.
            if (job.monthlySubmitOnly && (await newPopupCandidates(state, job)).length) return sendResponse({ ok: false });
            if (message.selectedJoinIds !== undefined) {
              const ids = message.selectedJoinIds;
              if (!Array.isArray(ids) || !ids.length || ids.length !== message.selectedRowCount || ids.length > MAX_VISIBLE_RESULTS ||
                  new Set(ids).size !== ids.length || !ids.every(id => typeof id === "string" && /^\d+$/.test(id))) return sendResponse({ ok: false });
              job.selectedJoinIds = [...ids].sort();
            }
            if (job.mode === "PRICE") {
              if (!["E", "J"].includes(message.mallPriceSource)) return sendResponse({ ok: false });
              job.mallPriceSource = message.mallPriceSource;
            }
          }
          if (job.monthlySubmitOnly && (job.submitStarted || ["POPUP_CONFIG", "SUBMIT_CLICKED", "RESULT_WAIT"].includes(message.stage))) {
            if (sender.tab?.id !== job.popupTabId || sender.frameId !== job.popupFrameId || !isTargetPopup(sender.url)) return sendResponse({ ok: false });
            if (message.stage === "SUBMIT_CLICKED" && !job.submitStarted && job.stage === "POPUP_CONFIG" &&
                message.submitMode === job.mode && message.payloadCount === job.selectedRowCount && job.selectedRowCount > 0 &&
                (!job.selectedJoinIds || JSON.stringify(message.joinIds) === JSON.stringify(job.selectedJoinIds)) &&
                (job.mode !== "PRICE" || (["E", "J"].includes(job.mallPriceSource) && message.mallPriceSource === job.mallPriceSource))) {
              job.submitStarted = true;
              job.submitStartedAt = now();
              setTimeout(() => void monitorResult(job.id), 30_100);
            } else if (message.stage === "RESULT_WAIT" && job.submitStarted && message.submitInvoked === true &&
                       message.submitMode === job.mode && message.payloadCount === job.selectedRowCount) {
              job.submitReceipt = { goodsKey: job.goodsKeys[0], mode: job.mode, popupTabId: job.popupTabId,
                frameId: job.popupFrameId, submitInvoked: true };
            } else if (message.stage !== "POPUP_CONFIG" || job.submitStarted) {
              if (message.stage === "SUBMIT_CLICKED" && !job.submitStarted) {
                await failJob(job.id, "MONTHLY_PRICE_POPUP_TARGET_MISMATCH", "선택한 쇼핑몰 행과 송신창 대상을 확인하세요.");
              }
              return sendResponse({ ok: false });
            }
          }
          if (job.monthlySubmitOnly && message.stage === "SEARCH_SUBMITTED") job.searchJournalVersion = 25;
          job.stage = String(message.stage || job.stage);
          job.selectedRowCount = Number(message.selectedRowCount || job.selectedRowCount || 0);
          job.totalResultCount = Number(message.totalResultCount || job.totalResultCount || 0);
          job.message = String(message.message || job.message || "");
          job.assignmentBusy = false;
          job.updatedAt = now();
          await saveState(state);
          if (job.stage === "POPUP_OPENING") setTimeout(() => void bindPopup(job.id), 120);
          if (job.stage === "RESULT_WAIT") setTimeout(() => void monitorResult(job.id), 300);
        }
        return sendResponse({ ok: Boolean(job && job.status === "RUNNING") });
      }
      if (message?.type === "A21_SPLIT_REQUIRED") {
        await splitBatch(String(message.jobId), Number(message.totalResultCount || 0));
        return sendResponse({ ok: true });
      }
      if (message?.type === "A21_JOB_SUCCESS") {
        await completeJob(String(message.jobId), String(message.message || "수정전송 성공 확인"));
        return sendResponse({ ok: true });
      }
      if (message?.type === "A21_JOB_FAILURE") {
        const live = (await loadState())?.jobs.find(item => item.id === message.jobId);
        if (live?.monthlySubmitOnly) {
          const fromList = sender.tab?.id === live.workerTabId && sender.frameId === live.workerFrameId && listStages.includes(live.stage);
          const fromPopup = sender.tab?.id === live.popupTabId && sender.frameId === live.popupFrameId && isTargetPopup(sender.url) &&
            ["POPUP_CONFIG", "SUBMIT_CLICKED"].includes(live.stage);
          if (!fromList && !fromPopup) return sendResponse({ ok: false });
        }
        await failJob(String(message.jobId), String(message.code || "V020_FAILED"), String(message.message || "작업 실패"));
        return sendResponse({ ok: true });
      }
      if (message?.type === "A21_POPUP_CLAIM_V020") {
        const tabId = sender?.tab?.id;
        const state = await loadState();
        const candidates = state?.jobs?.filter((item) => item.status === "RUNNING" && ["POPUP_OPENING", "POPUP_CONFIG"].includes(item.stage)) || [];
        if (!state || state.state !== "RUNNING" || !Number.isInteger(tabId) || candidates.length !== 1) return sendResponse({ ok: false, error: "popup_claim_not_unique" });
        const job = candidates[0];
        if (job.monthlySubmitOnly && (!isTargetPopup(sender.url) || sender.frameId !== 0 || job.submitStarted || (!job.popupTabId && sender.tab.openerTabId !== job.workerTabId))) return sendResponse({ ok: false });
        if (!job.popupTabId) job.popupTabId = tabId;
        if (job.popupTabId !== tabId) return sendResponse({ ok: false, error: "popup_claim_tab_mismatch" });
        job.popupWindowId = sender?.tab?.windowId ?? null;
        job.popupFrameId = sender?.frameId ?? 0;
        job.stage = "POPUP_CONFIG";
        job.message = `${job.mode === "PRICE" ? "판매가" : "옵션"} 송신창 self-claim 완료`;
        await saveState(state);
        return sendResponse({ ok: true, assignment: { runId: state.runId, jobId: job.id, mode: job.mode, mallPriceSource: job.mallPriceSource, selectedJoinIds: job.selectedJoinIds } });
      }
      return sendResponse({ ok: false, error: "unsupported_message" });
    } catch (error) {
      return sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (permitId) submitPermitsInFlight.delete(permitId);
    }
  };
  if (["A21_STAGE", "A21_POPUP_CLAIM_V020", "A21_JOB_FAILURE"].includes(message.type)) void withAssignmentState(respond);
  else void respond();
  return true;
});
