const CONTENT = "content-group-canary.mjs";
const BACKGROUND = "background-root.mjs";
const AGENT = "shopling-market-auto-agent.mjs";
const BRIDGE = "commerce-os-market-auto-bridge.mjs";
const ADMIN_HOST = '["a.shopling.co.kr","kt.shopling.co.kr"].includes(location.hostname)';

function patch(source: string, before: string, after: string) {
  if (source.split(before).length !== 2) throw new Error("SEO_A18_SOURCE_MISMATCH: " + before);
  return source.replace(before, () => after);
}

function replaceSection(source: string, from: string, to: string, replacement: string) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + from.length);
  if (start < 0 || end < 0 || source.indexOf(from, start + from.length) >= 0) {
    throw new Error("SEO_A18_SECTION_MISMATCH: " + from);
  }
  return source.slice(0, start) + replacement + "\n\n" + source.slice(end);
}

export function buildShoplingMarketSerialV0351(
  input: Record<string, string>,
  coordinator: string,
  resume: string,
) {
  const output = { ...input };
  const manifest = JSON.parse(output["manifest.json"]);
  if (manifest.version !== "0.3.50") throw new Error("SEO_A18_BASE_MISMATCH");
  let content = replaceSection(output[CONTENT], "  async function selectedCoordinatorTick() {",
    "  async function startSelectedQueue(", coordinator.trimEnd());
  content = patch(content, "const MAX_PARALLEL_PRODUCTS = 3;", "const MAX_PARALLEL_PRODUCTS = 1;");
  content = patch(content, "      const applied = forceSelect(select, profilePattern);", `
      const guard = globalThis.shoplingRegistrationCoverage;
      if (guard.applies(task) && await guard.choose(task, mallIdCheckboxes(), "probe")) {
        await patchWorkerState(state, {stage:"id_profile_selected", stepAt:Date.now(),
          directAccountScope:true, message:task.profile + " 상품그룹의 판매자 계정 전체 일치"});
        return;
      }
      const applied = forceSelect(select, profilePattern);`);
  content = patch(content, "    const evidence = ensureMallIdsChecked();", `
    const coverage = globalThis.shoplingRegistrationCoverage;
    const guarded = coverage.applies(task);
    const evidence = guarded
      ? ((state.directAccountScope || optionText(select) === task.profile) && await coverage.choose(task, mallIdCheckboxes(), true))
      : ensureMallIdsChecked();
    if (!evidence) {
      if (age < 5000) return;
      await failTask(state, "market_scope_incomplete", task.profile + " 온채널·SSG 포함 판매계정 누락 또는 중복. 저장검색을 확인하세요.");
      return;
    }`);
  content = patch(content, "    click(confirmButton);", `
    if (guarded && ((!state.directAccountScope && optionText(select) !== task.profile) || confirmButton !== mallIdConfirmButton() ||
        !(await coverage.choose(task, mallIdCheckboxes(), false)))) {
      await failTask(state, "market_scope_changed", task.profile + " 쇼핑몰 계정이 변경되어 중단했습니다.");
      return;
    }
    click(confirmButton);`);
  content = patch(content, "    const basics = recovery.inspectBasics(document);", `
    const verifyTemplates = globalThis.shoplingRegistrationCoverage.templates;
    if (optionText(select) === task.profile && !(await verifyTemplates(task, document, true))) {
      if (age < 10000) return;
      await failTask(state, "market_templates_incomplete", task.profile + " 선택 계정 또는 기본정보·배송정보 확인 필요");
      return;
    }
    const basics = recovery.inspectBasics(document);`);
  content = patch(content, "    const mapping = applyPreProdMapping();", `
    const categoryMapping = task.profile === "도매1" ? globalThis.shoplingRegistrationCoverage.categoryMapping : null;
    const mapping = applyPreProdMapping(categoryMapping);`);
  content = patch(content, "    const readback = recovery.inspectBasics(document);", `
    if (!(await verifyTemplates(task, document, false))) {
      await failTask(state, "market_templates_changed", "전송 설정 적용 후 계정 또는 양식이 변경되었습니다.");
      return;
    }
    const readback = recovery.inspectBasics(document);`);
  content = patch(content, "    const current = await getWorkerState(state.runId, task.goodsKey);\n    if (!current || current.status !== \"running\" || (await storageGet(recovery.constants.stop))[recovery.constants.stop]) return;", `
    const retailReady = await globalThis.shoplingRegistrationCoverage.retailOptions(task, document, sendButton);
    if (!retailReady) {
      await failTask(state, "retail_options_unverified", "토스 옵션 저장·쿠팡 보존 또는 A18 옵션명·공용 체크 확인 필요");
      return;
    }
    const current = await getWorkerState(state.runId, task.goodsKey);
    if (!current || current.status !== "running" || (await storageGet(recovery.constants.stop))[recovery.constants.stop]) return;`);
  content = patch(content, "    click(sendButton);", `
    if (!sendButton.isConnected || optionText(select) !== task.profile || !(await verifyTemplates(task, document, false))) {
      await failTask(armed, "market_templates_stale", "송신 직전 계정과 양식 재확인 필요. 재전송하지 않습니다.");
      return;
    }
    if (task.profile === "도매1" && !categoryMapping?.(document, false)) {
      await failTask(armed, "category_mapping_changed", "송신 직전 도매1 카테고리 매핑 또는 기본정보 전송 설정이 바뀌어 중단했습니다.");
      return;
    }
    if (!retailReady()) {
      await failTask(armed, "retail_options_changed", "송신 직전 소매 옵션 설정이 바뀌어 중단했습니다. 재전송하지 않습니다.");
      return;
    }
    click(sendButton);`);
  content = patch(content, '    if (existing?.status === "running") return { ok: false, error: "selected_shopling_queue_already_running",',
    '    if (["running", "confirm_needed"].includes(existing?.status)) return { ok: false, error: "selected_shopling_queue_already_running",');
  const popupHost = 'location.hostname === "a.shopling.co.kr" && /';
  if (content.split(popupHost).length !== 3) throw new Error("SEO_A18_POPUP_HOST_MISMATCH");
  content = content.replaceAll(popupHost, ADMIN_HOST + " && /");
  for (const [step, anchor] of [
    ["register", '      await patchWorkerState(state, {\n        stage: "register_clicked",'],
    ["choose", '    await patchWorkerState(state, {\n      stage: "id_choice_submitted",'],
    ["submit", '    await patchWorkerState(current, { stage: "arming",'],
  ]) {
    const indent = anchor.slice(0, anchor.indexOf("await"));
    content = patch(content, anchor,
      indent + 'if (!(await reserveSerialA18StepV0351(state, "' + step + '"))) return;\n' + anchor);
  }
  content = patch(content,
    '    const arm = await sendMessage({ type: ARM_MESSAGE, runId: state.runId, goodsKey: task.goodsKey });\n' +
    '    if (!arm?.ok) { await failTask(current, "submit_lock_failed", "송신 잠금 실패: " + text(arm?.message || arm?.error)); return; }\n',
    "    // The durable server lock was already confirmed before the original popup opened.\n");
  content = patch(content, "    const hasSuccess = direct.success || frameHasSuccess;",
    "    if (direct.processing || (expectedFrames > 0 && !allFramesSettled)) return;\n" +
    "    const hasSuccess = direct.success || frameHasSuccess;");
  content = patch(content, '    const crossedSubmitBoundary = ["submit_armed", "submit_clicked"].includes(state.stage);',
    '    const crossedSubmitBoundary = ["register_clicked", "id_profile_selected", "id_choice_submitted",\n' +
    '      "pre_profile_selected", "pre_mapping_ready", "arming", "submit_armed", "submit_clicked"].includes(state.stage);');
  content = patch(content, '      if (isSubmitResultPage() && state.stage === "submit_armed") {',
    '      if (!context.serialA18 && isSubmitResultPage() && state.stage === "submit_armed") {');

  let background = patch(output[BACKGROUND], "// No recovery of unrelated/pre-existing result tabs on extension startup.",
    resume + "\n// No recovery of unrelated/pre-existing result tabs on extension startup.");
  background = patch(background, "  if (message.type === MARKET_AUTO_BG_HANDOFF) {", [
    '  if (message.type === "commerce-os-shopling-a18-pilot-v0351") {',
    "    changeA18PilotV0351(message, sender).then(sendResponse, () => sendResponse({ ok: false }));",
    "    return true;",
    "  }",
    "",
    '  if (message.type === "commerce-os-shopling-a18-agent-owner-v0351") {',
    "    allowA18AutoAgentV0351(sender).then(sendResponse, () => sendResponse({ ok: false }));",
    "    return true;",
    "  }",
    "",
    '  if (message.type === "commerce-os-shopling-a18-step-v0351") {',
    "    reserveA18StepV0351(message, sender).then(sendResponse, () => sendResponse({ ok: false }));",
    "    return true;",
    "  }",
    "",
    "  if (message.type === MARKET_AUTO_BG_HANDOFF) {",
  ].join("\n"));
  background = patch(background, "marketAutoAddToken(token, orchestrationId).then(() => marketAutoAgentId())",
    "marketAutoAddToken(token, orchestrationId).then(() => { void bootstrapExistingA18V0351().catch(() => null); return marketAutoAgentId(); })");
  background = patch(background, "      return { ok: true, resumed: true, reused: true, controlTabId: ownedTab.id };",
    "      if (marketCoordinatorA18UrlV0349(ownedTab.url)) await bootstrapExistingA18V0351();\n" +
    "      return { ok: true, resumed: true, reused: true, controlTabId: ownedTab.id };");
  background = patch(background, "    return { ok: true, resumed: true, reused: true, controlTabId: existingA18.id };",
    "    await bootstrapExistingA18V0351();\n    return { ok: true, resumed: true, reused: true, controlTabId: existingA18.id };");
  background = patch(background,
    '  if (!tasks.length || tasks.length > 6) return { ok: false, error: "invalid_parallel_worker_tasks" };',
    '  const serialA18 = !globalThis.ShoplingRecoveryV0343.isDiagnostic(runId);\n' +
    '  if (!tasks.length || tasks.length > (serialA18 ? 1 : 6)) return { ok: false, error: "invalid_parallel_worker_tasks" };\n' +
    '  if (serialA18 && !(await verifyA18WorkerStartV0351(runId, tasks[0], sender))) return { ok: false, error: "a18_serial_assignment_required" };');
  background = patch(background, "        goodsKey: task.goodsKey,\n        task,\n        rootWindowId: cloned.workerWindowId,",
    "        goodsKey: task.goodsKey,\n        task,\n        serialA18,\n        rootWindowId: cloned.workerWindowId,");
  background = patch(background, "    if (tabs.includes(tabId) || windows.includes(windowId)) return assignment;",
    "    if (tabs.includes(tabId) || (!assignment.serialA18 && windows.includes(windowId))) return assignment;");
  background = patch(background, "        candidate?.status === \"active\" && candidateGoodsKeys.has(text(candidate.goodsKey))",
    "        candidate?.status === \"active\" && !candidate.serialA18 && candidateGoodsKeys.has(text(candidate.goodsKey))");
  background = patch(background, "    || (Array.isArray(assignment.windowIds) && assignment.windowIds.includes(windowId));",
    "    || (!assignment.serialA18 && Array.isArray(assignment.windowIds) && assignment.windowIds.includes(windowId));");
  background = patch(background, "    task: assignment.task,\n  };\n}\n\nasync function recoverServerWorkerContext",
    "    task: assignment.task,\n    serialA18: assignment.serialA18 === true,\n  };\n}\n\nasync function recoverServerWorkerContext");
  background = patch(background, "  const current = await getWorkerMeta();\n  if (current?.runId === runId) {",
    "  const current = await getWorkerMeta();\n  if (await isSerialA18RunV0351(runId)) return { worker: false, control: false, error: 'original_result_tab_required' };\n" +
    "  if (current?.runId === runId) {");
  background = patch(background, "  const hasSuccess = settledFrames.some((row) => row.success === true);",
    "  if (await isSerialA18RunV0351(runId)) return;\n" +
    "  const hasSuccess = settledFrames.some((row) => row.success === true);");
  background = patch(background, '    openParallelWorkers(runId, message.tasks, sender).then(sendResponse).catch((error) => sendResponse({',
    '    const operation = a18StepMutationV0351.then(() => openParallelWorkers(runId, message.tasks, sender));\n' +
    '    a18StepMutationV0351 = operation.catch(() => null);\n' +
    '    operation.then(sendResponse).catch((error) => sendResponse({');
  background = patch(background, '      if (!context) return { ok: false, error: "parallel_worker_report_identity_mismatch" };',
    '      if (!context) return { ok: false, error: "parallel_worker_report_identity_mismatch" };\n' +
    '      if (message.outcome === "sent" && context.serialA18) return reportOriginalA18ResultV0351(message, sender);');
  background = patch(background,
    '  if (stored[r.constants.queue]?.status === "running" || stored[r.constants.diagnostic]?.status === "running") {\n    return { ok: false, error: "safe_send_existing_run_active",',
    '  if (["running", "confirm_needed"].includes(stored[r.constants.queue]?.status) || stored[r.constants.diagnostic]?.status === "running") {\n    return { ok: false, error: "safe_send_existing_run_active",');
  background = replaceSection(background, "  const claim = await selectedClaimApi(runId, item.jobId, []);",
    '\n}\nchrome.runtime.onMessage.addListener((message, sender, sendResponse) => {\n  const r = globalThis.ShoplingRecoveryV0343;\n  if (!r || message?.type !== r.constants.safeSendStartMessage)',
    '  await marketAutoStorageSet({ [r.constants.stop]: false, [r.constants.queue]: {\n' +
    '    status: "running", jobIds: [item.jobId], batchRunId: runId, results: [], startedAt: now, updatedAt: now,\n' +
    '  } });\n  await bootstrapExistingA18V0351();\n  return { ok: true, runId, queued: true, directSafeStart: true };');

  let agent = patch(output[AGENT],
    '    if (intent && intent.status === "pending" && Number(intent.createdAt || 0) >= Number(active.startedAt || 0)) return false;',
    '    const age = Date.now() - Number(intent?.createdAt || 0);\n' +
    '    if (intent?.status === "pending" && intent.autoOrchestrationId === active.orchestrationId\n' +
    '      && Number(intent.createdAt) >= Number(active.startedAt || 0) && age >= 0 && age <= 90000) return false;');
  agent = patch(agent, "      if (context && context.worker) return;",
    '      if (context && context.worker) return;\n' +
    '      if (!(await send({ type: "commerce-os-shopling-a18-agent-owner-v0351" }))?.ok) return;');
  agent = patch(agent,
    '        if (queue && queue.status === "running" && queueStartedAt >= activeStartedAt) {',
    '        if (queueStartedAt >= activeStartedAt && ["running", "confirm_needed"].includes(queue?.status)) {');
  agent = patch(agent, '        await ensureIntent(active);\n        return;',
    '        if (Date.now() - Number(active.lastHeartbeatAt || 0) >= HEARTBEAT_MS) {\n' +
    '          const beat = await send({ type: BG_HEARTBEAT, token: active.token, orchestrationId: active.orchestrationId });\n' +
    '          if (!beat?.ok) return;\n' +
    '          await set({ [ACTIVE_KEY]: { ...active, lastHeartbeatAt: Date.now() } });\n' +
    '        }\n        await ensureIntent(active);\n        await send({ type: BG_RESUME_RUNNING_QUEUE });\n        return;');
  agent = patch(agent, "      await ensureIntent(next);",
    "      await ensureIntent(next);\n      await send({ type: BG_RESUME_RUNNING_QUEUE });");
  output[AGENT] = agent;
  output[CONTENT] = content;
  output[BACKGROUND] = background;
  output[BRIDGE] = patch(output[BRIDGE], 'version: "0.3.30"', "version: chrome.runtime.getManifest().version")
    .replaceAll(/commerce-os-shopling-market-auto-(probe(?:-ack)?|handoff(?:-ack)?)-v0330/g, "commerce-os-shopling-market-auto-$1-v0351");
  const popup = patch(output["popup.js"], 'host === "a.shopling.co.kr"', '["a.shopling.co.kr", "kt.shopling.co.kr"].includes(host)');
  // The start and diagnostic buttons check the active tab before locating the A18 frame.
  output["popup.js"] = patch(popup,
    'if (!tab || !Number.isInteger(tab.id) || !/^https?:\\/\\/a\\.shopling\\.co\\.kr\\//i.test(String(tab.url || ""))) return null;',
    'if (!tab || tabs.length !== 1 || tab.pendingUrl || !Number.isInteger(tab.id) || !/^https:\\/\\/(?:a|kt)\\.shopling\\.co\\.kr\\//i.test(String(tab.url || ""))) return null;')
    + "\n" + A18_PILOT_POPUP_V0351;
  output["popup.js"] = patch(output["popup.js"],
    "Shopling 관리자 A18 탭을 활성화한 뒤 다시 실행하세요.",
    "현재 탭을 확인하지 못해 시작하지 않았습니다. 샵플링 관리자(a 또는 kt)의 A18 화면이 완전히 열린 뒤 확장을 열어 주세요.");
  output["popup.html"] = patch(output["popup.html"], "<h1>Shopling Market Sender v0.3.43 · 안전 대량전송</h1>",
    "<h1>Shopling Market Sender v0.3.51</h1>\n" +
    '<section class="status" aria-label="첫 마켓전송 확인">' +
    '<div id="a18PilotStatus" aria-live="polite">대기열 상태 확인 중…</div>' +
    '<button id="a18PilotOnce" type="button" disabled>기존 대기 상품코드 1개 시험 전송</button>' +
    '<button id="a18PilotResume" type="button" hidden disabled>나머지 자동전송 재개</button></section>');
  output["popup.html"] = patch(output["popup.html"],
    "<div class=\"sub\">최신 SEO 대량등록 중 fresh pending만 선택합니다. A18 내부 프레임에 직접 연결해 원본 화면을 새로고침하지 않고 최대 3상품/18채널씩 순차 병렬 처리합니다.</div>",
    '<div class="sub">기존 대기 상품코드를 한 개씩 전송하고 원래 Shopling 결과를 확인합니다.</div>');
  manifest.version = "0.3.51";
  manifest.description = "온채널 표준매핑 확인 · 기존 A18 탭에 연결하고 상품코드 한 개씩 원본 전송 결과를 확인합니다.";
  manifest.action.default_title = "Shopling Market Sender v0.3.51";
  output["manifest.json"] = JSON.stringify(manifest, null, 2);
  output["VERSION.txt"] = "Shopling Market Sender v0.3.51\n";
  output["README.txt"] = "기존 A18 탭 재연결 · 상품코드 한 개씩 전송 및 원본 결과 확인 · 미확정 전송 자동 재시도 차단\n";
  for (const name of [AGENT, CONTENT, BACKGROUND, BRIDGE, "popup.js"]) new Function(output[name]);
  return output;
}

const A18_PILOT_POPUP_V0351 = String.raw`
(() => {
  const status = document.getElementById("a18PilotStatus");
  const once = document.getElementById("a18PilotOnce");
  const resume = document.getElementById("a18PilotResume");
  let requesting = false;
  function send(action) {
    return chrome.runtime.sendMessage({ type: "commerce-os-shopling-a18-pilot-v0351", action });
  }
  async function refresh() {
    if (requesting) return;
    const result = await send("status").catch(() => null);
    if (!result?.ok) {
      status.textContent = "확장프로그램 연결 확인 필요";
      once.disabled = true;
      resume.disabled = true;
      return;
    }
    const label = {
      waiting: result.queueReady ? "기존 대기열 연결 완료 · 시험 전송 대기" : "Commerce OS 물갈이 화면에서 기존 대기열을 연결해 주세요.",
      armed: "기존 대기 상품코드 1개 확인 중",
      running: "상품코드 " + result.goodsKey + "의 원래 Shopling 결과 확인 중",
      verified: "상품코드 " + result.goodsKey + " 전송 확인 · 나머지 대기 중",
      already_registered: "이미 등록된 상품코드를 건너뛰었습니다. 실제 전송 확인 전입니다.",
      needs_review: "원래 Shopling 전송 결과 확인 필요",
      automatic: "자동전송 연결 완료",
    }[result.status];
    status.textContent = label || "전송 대기";
    once.hidden = !["waiting", "already_registered"].includes(result.status);
    once.disabled = !result.queueReady;
    resume.hidden = result.status !== "verified";
    resume.disabled = !result.queueReady;
  }
  for (const [button, action] of [[once, "arm"], [resume, "resume"]]) {
    button.addEventListener("click", async () => {
      if (requesting) return;
      requesting = true;
      button.disabled = true;
      try { await send(action); } finally { requesting = false; await refresh(); }
    });
  }
  void refresh();
  setInterval(() => void refresh(), 1000);
})();
`;
