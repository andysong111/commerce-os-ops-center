import { optionFingerprint, parseOptionSource, planOptionStock, submitOptionStock } from "./domeggook-option-stock.mjs";
const LIST = "https://www.domeggook.com/main/mySell/register/my_sellList.php";
const QUANTITY_POST = new URL("my_sellIng.php", LIST).href;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function listUrl(mode, itemNo, page) {
  const url = new URL(LIST);
  url.searchParams.set("mode", ["LOW_STOCK", "ALL"].includes(mode) ? "" : mode);
  if (mode === "LOW_STOCK") url.searchParams.set("qty", "1000");
  if (itemNo) {
    url.searchParams.set("cat", "n");
    url.searchParams.set("word", itemNo);
  }
  if (page) url.searchParams.set("pagenum", String(page));
  return url.href;
}

// Serialized into the seller tab. The same row inspection runs again immediately before the click.
export function inspectSalePage({ url, accountId, submitItemNo, expectedQuantity }) {
  if (location.origin === new URL(url).origin && location.pathname === "/ssl/member/mem_loginForm.php") {
    return { state: "wrongAccount" };
  }
  if (location.href !== url || document.readyState !== "complete") return { state: "loading" };
  const header = document.querySelector("#rightMenu");
  const member = header?.querySelector('a[href*="/main/member/mem_formRegular.php"]');
  const tokens = (member?.textContent || "").toLowerCase().split(/[^a-z0-9._-]+/);
  if (!header || !member || !tokens.includes(accountId.toLowerCase())
    || ![...header.querySelectorAll("a")].some(a => a.textContent.trim() === "로그아웃")) {
    return { state: "wrongAccount" };
  }
  const query = new URL(url).searchParams;
  const mode = query.get("mode");
  const filter = document.forms.namedItem("frmRegistSearch");
  const lowStock = mode === "" && query.get("qty") === "1000";
  const qtyFilter = filter?.elements.namedItem("qty");
  if (!["", "NONE", "DONE"].includes(mode) || filter?.elements.namedItem("mode")?.value !== mode
    || (mode === "" && (lowStock ? qtyFilter?.value !== "1000" : qtyFilter?.value !== ""))
    || (query.has("word") && (filter.elements.namedItem("cat")?.value !== "n"
      || filter.elements.namedItem("word")?.value !== query.get("word")))) return { state: "wrongFilter" };
  const total = document.body.innerText.match(/총\s*([\d,]+)\s*개의\s*상품/);
  if (!total) return { state: "loading" };
  const count = Number(total[1].replaceAll(",", ""));
  const rows = [];
  let target;
  for (const check of document.querySelectorAll('input[type=checkbox][id^=itemChk]')) {
    const itemNo = /^itemChk(\d{6,12})$/.exec(check.id)?.[1];
    if (!itemNo) continue;
    const tr = check.closest("tr");
    const state = tr?.cells[3]?.innerText.trim();
    const product = tr?.querySelector('a[href^="/main/item/itemView.php?no="]');
    const itemLink = product && new URL(product.href);
    if (!tr || itemLink?.searchParams.get("no") !== itemNo) return { state: "invalidRow" };
    const forms = [...tr.querySelectorAll("form")].filter(f => f.elements.namedItem("mode")?.value === "setQty");
    const form = forms.length === 1 && forms[0];
    const input = form?.elements?.namedItem("qty");
    const buttons = form ? [...form.querySelectorAll('input[type="submit"]')] : [];
    const button = buttons.length === 1 && buttons[0];
    const valid = form && form.action === new URL("my_sellIng.php", url).href
      && form.method === "post" && form.target === "actionFrame" && form.elements.namedItem("no")?.value === itemNo
      && form.getAttribute("onsubmit")?.replace(/\s/g, "") === "returnchkSetQty(this);"
      && [...new FormData(form).keys()].sort().join(",") === "mode,no,qty"
      && input?.type === "text" && !input.disabled && !input.readOnly && button?.value === "현재수량변경"
      && !button.disabled && !["formaction", "formmethod", "formtarget", "name"].some(attr => button.hasAttribute(attr));
    const value = valid && input.value === input.defaultValue && /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(input.value)
      ? Number(input.value.replaceAll(",", "")) : null;
    const approved = tr.querySelector('[id="itemStatus' + itemNo + '"]')?.value === "DONE";
    const optionStock = !forms.length && tr.innerText.includes("상품주문옵션 확인/수정");
    const optionSource = optionStock && mode === "" ? document.getElementById("setOptInp" + itemNo)?.value : undefined;
    rows.push({ itemNo, state, approved, quantity: value, optionStock, optionSource });
    const eligible = lowStock
      ? Number.isInteger(value) && value >= 0 && value <= 1000 && value === expectedQuantity
      : mode === "NONE" && approved && state === "판매종료" && value === 0;
    if (itemNo === submitItemNo && eligible) target = { input, button };
  }
  if (count > 0 && !rows.length) return { state: "loading" };
  if (new Set(rows.map(r => r.itemNo)).size !== rows.length || rows.length > count) return { state: "invalidRow" };
  if (submitItemNo) {
    if ((!lowStock && mode !== "NONE") || query.get("word") !== submitItemNo || count !== 1 || rows.length !== 1 || !target) {
      return { state: "changed" };
    }
    target.input.value = "9999";
    target.button.click();
    return { state: "clicked" };
  }
  return { state: "ready", count, rows };
}

export function matchesQuantityRequest(event, frameId, itemNo) {
  const { request } = event;
  const body = new URLSearchParams(request?.postData || "");
  return event.frameId === frameId && request?.url === QUANTITY_POST && request.method === "POST"
    && [...body.keys()].sort().join(",") === "mode,no,qty"
    && body.get("mode") === "setQty" && body.get("no") === itemNo && body.get("qty") === "9999";
}

export function createSoldOutBrowser(session, accountId, deadline, screenWaitMs = 150_000, popupContext) {
  function budget() {
    const left = Math.min(screenWaitMs, deadline - Date.now());
    if (left <= 0) fail("DOMEGGOOK_SOLD_OUT_DEADLINE", "판매종료 점검 시간을 초과했습니다.");
    return left;
  }
  async function inspect(url, submitItemNo, expectedQuantity) {
    const arg = { url, accountId, submitItemNo, expectedQuantity };
    const result = await session.send("Runtime.evaluate", {
      expression: "(" + inspectSalePage.toString() + ")(" + JSON.stringify(arg) + ")",
      returnByValue: true, userGesture: Boolean(submitItemNo),
    }, budget());
    if (result.exceptionDetails) fail("DOMEGGOOK_SOLD_OUT_DOM", "판매관리 화면 구조를 확인하지 못했습니다.");
    return result.result.value;
  }
  async function read(mode, itemNo, page = 0) {
    const url = listUrl(mode, itemNo, page);
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const nav = await session.send("Page.navigate", { url }, budget());
        if (!nav.errorText) {
          const stop = Date.now() + budget();
          do {
            const snapshot = await inspect(url);
            if (snapshot.state === "ready") {
              if (itemNo && (snapshot.count !== snapshot.rows.length || snapshot.rows.some(r => r.itemNo !== itemNo))) {
                fail("DOMEGGOOK_STOCK_SCOPE", "상품번호 검색 결과가 대상과 다릅니다.");
              }
              return snapshot;
            }
            if (snapshot.state !== "loading") fail("DOMEGGOOK_STOCK_PAGE", "계정·검색조건·상품 행이 일치하지 않습니다.");
            await wait(300);
          } while (Date.now() < stop);
        }
      } catch (error) {
        if (error.code !== "CDP_COMMAND_TIMEOUT" || attempt === 2) throw error;
      }
    }
    fail("DOMEGGOOK_SOLD_OUT_TIMEOUT", "판매관리 목록을 다시 조회했으나 화면이 준비되지 않았습니다.");
  }
  async function submit(itemNo, guard, mode = "NONE", expectedQuantity = 0) {
    const url = listUrl(mode, itemNo);
    const { frameTree } = await session.send("Page.getFrameTree", {}, budget());
    const frames = (frameTree.childFrames || []).filter(f => f.frame.name === "actionFrame");
    if (frameTree.frame.url !== url || frames.length !== 1) fail("DOMEGGOOK_STOCK_FRAME", "수량 변경 프레임을 확인하지 못했습니다.");
    const frameId = frames[0].frame.id;
    let confirmed = false, sentId, responseCode, rejected = false, canceledConfirm = false;
    const commands = [];
    function command(method, params, onSuccess) {
      commands.push(session.send(method, params, 5_000).then(onSuccess).catch(() => { rejected = true; }));
    }
    const remove = [
      session.on("Page.javascriptDialogOpening", e => {
        const accept = !confirmed && !rejected && e.type === "confirm" && e.url === url
          && /^현재수량을\s*9,999개로\s*변경\s*하겠습니까\?$/.test(e.message.trim());
        if (accept) confirmed = true;
        else if (!(e.type === "alert" && sentId && e.url === QUANTITY_POST)) rejected = true;
        command("Page.handleJavaScriptDialog", { accept }, () => {
          if (!accept && e.type === "confirm" && e.url === url) canceledConfirm = true;
        });
      }),
      session.on("Fetch.requestPaused", e => {
        if (confirmed && !rejected && !sentId && e.networkId && matchesQuantityRequest(e, frameId, itemNo)) {
          sentId = e.networkId;
          command("Fetch.continueRequest", { requestId: e.requestId });
        } else {
          rejected = true;
          command("Fetch.failRequest", { requestId: e.requestId, errorReason: "Aborted" });
        }
      }),
      session.on("Network.responseReceived", e => {
        if (sentId && e.requestId === sentId && e.response.url === QUANTITY_POST) responseCode = e.response.status;
      }),
      session.on("Network.requestWillBeSent", e => {
        if (sentId && e.requestId === sentId && e.redirectResponse?.url === QUANTITY_POST) responseCode = e.redirectResponse.status;
      }),
    ];
    try {
      await session.send("Fetch.enable", { patterns: [{ urlPattern: QUANTITY_POST + "*", requestStage: "Request" }] }, budget());
      guard.begin([itemNo]);
      const result = await inspect(url, itemNo, expectedQuantity);
      if (result.state !== "clicked") {
        if (!sentId && !confirmed) guard.clear();
        fail("DOMEGGOOK_STOCK_CHANGED", "버튼을 누르기 직전에 상품 상태나 수량이 변경되었습니다.");
      }
      const stop = Date.now() + budget();
      while (!rejected && responseCode === undefined && Date.now() < stop) await wait(100);
      await Promise.all(commands);
      if (canceledConfirm && !confirmed && !sentId) guard.clear();
      if (rejected || !confirmed || !sentId || !(responseCode >= 200 && responseCode < 400)) {
        fail("DOMEGGOOK_STOCK_POST_UNCONFIRMED", "수량 변경 확인창 또는 원본 요청의 응답을 확인하지 못했습니다.");
      }
      return responseCode;
    } finally {
      for (const off of remove) off();
      // Keep any outstanding request intercepted until the isolated tab closes on failure.
      if (!rejected && responseCode >= 200 && responseCode < 400) await session.send("Fetch.disable").catch(() => {});
    }
  }
  function submitOptions(itemNo, plan, guard) {
    return submitOptionStock({ session, ...popupContext, openerUrl: listUrl("LOW_STOCK", itemNo), itemNo, plan, guard, budget });
  }
  return { read, submit, submitOptions };
}

export async function restoreSoldOutItems(browser, { execute, quantityGuard, progress, lowStock = false, onVerified, excludedItemNos = [], optionGuard }) {
  const listMode = lowStock ? "LOW_STOCK" : "NONE";
  const label = lowStock ? "재고 1,000개 이내" : "판매종료";
  function eligible(row) {
    return lowStock
      ? Number.isInteger(row?.quantity) && row.quantity >= 0 && row.quantity <= 1000
      : row?.state === "판매종료" && row.approved && row.quantity === 0;
  }
  const report = { found: null, candidates: [], skipped: [], restored: [], reconciled: [] };
  if (lowStock) Object.assign(report, { optionCandidates: [], optionRestored: [], optionReconciled: [] });
  progress[lowStock ? "lowStock" : "soldOut"] = report;
  function stage(label, itemNo) {
    progress.stage = itemNo ? label + " · " + itemNo : label;
    progress.attempt = undefined;
  }
  async function verify(itemNo) {
    stage(label + " 수량 변경 후 재조회", itemNo);
    for (let attempt = 1; attempt <= 2; attempt++) {
      progress.attempt = attempt;
      const ended = lowStock ? null : await browser.read("NONE", itemNo);
      const listing = await browser.read(lowStock ? "ALL" : "DONE", itemNo);
      const row = listing.rows[0];
      if (listing.count === 1 && row?.itemNo === itemNo && row.quantity === 9999
        && (lowStock || (ended.count === 0 && row.approved && ["진행중", "판매중"].includes(row.state)))) return;
      if (attempt === 1) await wait(500);
    }
    fail("DOMEGGOOK_STOCK_READBACK", label + " 상품의 갱신 결과를 확인하지 못해 재전송을 보류했습니다.");
  }
  async function verifyOptions(itemNo, targetHash) {
    stage("옵션 수량 저장 후 재조회", itemNo);
    for (let attempt = 1; attempt <= 2; attempt++) {
      progress.attempt = attempt;
      const listing = await browser.read("ALL", itemNo);
      const snapshot = parseOptionSource(listing.rows[0]?.optionSource);
      if (listing.count === 1 && listing.rows[0].itemNo === itemNo && snapshot && optionFingerprint(snapshot) === targetHash) return;
      if (attempt === 1) await wait(500);
    }
    fail("DOMEGGOOK_OPTION_READBACK", "옵션 수량·가격·노출·상태 재조회가 일치하지 않아 재전송을 보류했습니다.");
  }
  if (lowStock && optionGuard) {
    const prior = optionGuard.read();
    if (prior) {
      const [itemNo] = prior.itemNos;
      if (prior.itemNos.length !== 1 || !/^[a-f0-9]{64}$/.test(prior.expectedHash) || !Array.isArray(prior.codes) || !prior.codes.length) {
        fail("DOMEGGOOK_OPTION_GUARD", "보류 중인 옵션 저장 기록이 올바르지 않습니다.");
      }
      await verifyOptions(itemNo, prior.expectedHash);
      report.optionReconciled.push({itemNo, codes:prior.codes});
      if (execute) { await onVerified?.(); optionGuard.clear(); }
    }
  }
  stage(label + " 이전 수량 변경 결과 확인");
  if (execute && !quantityGuard) fail("DOMEGGOOK_STOCK_GUARD", "수량 변경 기록을 사용할 수 없습니다.");
  const pending = quantityGuard?.read();
  if (pending) {
    if (pending.itemNos.length !== 1) fail("DOMEGGOOK_STOCK_GUARD", "보류된 수량 변경 상품번호가 모호합니다.");
    await verify(pending.itemNos[0]);
    report.reconciled.push(pending.itemNos[0]);
    if (execute) { await onVerified?.(); quantityGuard.clear(); }
  }
  stage(label + " 목록 조회");
  const seen = new Set();
  let page = 0;
  do {
    const list = await browser.read(listMode, undefined, page++);
    report.found ??= list.count;
    if (report.found !== list.count || (list.count && !list.rows.length)) fail("DOMEGGOOK_STOCK_LIST_CHANGED", label + " 목록 건수가 변경되었습니다.");
    for (const row of list.rows) {
      if (seen.has(row.itemNo)) fail("DOMEGGOOK_STOCK_LIST_CHANGED", label + " 목록에서 중복 상품번호를 발견했습니다.");
      seen.add(row.itemNo);
      if (excludedItemNos.includes(row.itemNo)) report.skipped.push({ itemNo: row.itemNo, reason: "같은 상품의 갱신 요청이 이미 기록됨" });
      else if (lowStock && row.optionStock) {
        const plan = planOptionStock(row.optionSource);
        if (plan?.codes.length) {
          report.candidates.push(row.itemNo);
          report.optionCandidates.push({ itemNo: row.itemNo, codes: plan.codes, baseHash: plan.baseHash });
        } else report.skipped.push({ itemNo: row.itemNo, reason: plan ? "갱신 대상 판매중 옵션 없음" : "옵션 구성 확인 불가" });
      } else if (eligible(row)) report.candidates.push(row.itemNo);
      else report.skipped.push({ itemNo: row.itemNo, quantity: row.quantity,
        reason: row.optionStock ? "옵션별 수량 관리" : "상태·수량 조건 미충족" });
    }
  } while (seen.size < report.found);
  if (seen.size !== report.found) fail("DOMEGGOOK_STOCK_LIST_CHANGED", label + " 목록의 상품번호 수가 일치하지 않습니다.");
  if (!execute) return report;
  for (const itemNo of report.candidates) {
    stage(label + " 수량 변경 전 상품 재조회", itemNo);
    const fresh = await browser.read(listMode, itemNo);
    const row = fresh.rows[0];
    const option = lowStock && report.optionCandidates.find(entry => entry.itemNo === itemNo);
    if (option && fresh.count === 1 && row?.itemNo === itemNo && row.optionStock) {
      const plan = planOptionStock(row.optionSource);
      if (!plan || !plan.codes.length || plan.baseHash !== option.baseHash) {
        report.skipped.push({ itemNo, reason: "제출 전 옵션 변경" });
        continue;
      }
      if (!optionGuard) fail("DOMEGGOOK_OPTION_GUARD", "옵션 저장 기록을 사용할 수 없습니다.");
      stage("옵션 수량 9,999개 저장", itemNo);
      let responseCode;
      try { responseCode = await browser.submitOptions(itemNo, plan, optionGuard); }
      catch (error) {
        if (error.code !== "DOMEGGOOK_OPTION_VALIDATION") throw error;
        report.skipped.push({ itemNo, reason: "옵션 저장 조건 미충족", message: error.message });
        continue;
      }
      await verifyOptions(itemNo, plan.expectedHash);
      report.optionRestored.push({itemNo, codes:plan.codes, after:9999, responseCode});
      await onVerified?.();
      optionGuard.clear();
      continue;
    }
    if (option || fresh.count !== 1 || row?.itemNo !== itemNo || !eligible(row)) {
      report.skipped.push({ itemNo, reason: "제출 전 상태 변경" });
      continue;
    }
    stage(label + " 현재수량 9,999개 변경", itemNo);
    const before = row.quantity;
    const responseCode = await browser.submit(itemNo, quantityGuard, listMode, before);
    await verify(itemNo);
    report.restored.push({ itemNo, before, after: 9999, responseCode });
    await onVerified?.();
    quantityGuard.clear();
  }
  return report;
}
