import assert from "node:assert/strict";
import { createHash, X509Certificate } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CdpSession } from "../local-agent/src/chrome-cdp.mjs";
import { createDomeggookSubmissionGuard, domeggookFailureReceipt, runDomeggookPeriodExtension } from "../local-agent/src/domeggook-period-extension.mjs";
import { matchesQuantityRequest, restoreSoldOutItems } from "../local-agent/src/domeggook-sold-out.mjs";

const itemNo = "58343580";
const row = { itemNo, approved: true, state: "판매종료", quantity: 0 };
const listed = (...rows) => ({ count: rows.length, rows });
const accountId = "fixture123";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const post = "https://www.domeggook.com/main/mySell/register/my_sellIng.php";

test("only the one original setQty POST is eligible for release", () => {
  const request = { url: post, method: "POST", postData: "mode=setQty&no=58343580&qty=9999" };
  const matches = (patch = {}, frameId = "owned") => matchesQuantityRequest({ frameId, request: { ...request, ...patch } }, "owned", itemNo);
  assert.equal(matches(), true);
  for (const postData of ["mode=setAmt&no=58343580&amt=9999", "mode=setQty&no=58343581&qty=9999",
    request.postData + "&amt=780", request.postData + "&qty=0", "mode=setQty&no=58343580&qty=0"]) {
    assert.equal(matches({ postData }), false);
  }
  assert.equal(matches({}, "wrong"), false);
  assert.equal(matches({ url: post + "?other=1" }), false);
  assert.equal(matches({ method: "GET" }), false);
});

test("pagination completes before writes, ignores nonzero stock and rechecks stale candidates", async () => {
  const calls = [];
  const other = { ...row, itemNo: "12345678", quantity: 15 };
  const browser = { async read(mode, no, page) {
    calls.push([mode, no, page]);
    if (no) return listed({ ...row, quantity: 4 });
    return { count: 2, rows: [page ? other : row] };
  }, async submit() { assert.fail("must not submit"); } };
  const report = await restoreSoldOutItems(browser, { execute: true, quantityGuard: { read: () => null }, progress: {} });
  assert.deepEqual(report.candidates, [itemNo]);
  assert.equal(report.skipped.length, 2);
  assert.deepEqual(calls, [["NONE", undefined, 0], ["NONE", undefined, 1], ["NONE", itemNo, undefined]]);
  browser.read = async () => ({ count: 2, rows: [row] });
  await assert.rejects(restoreSoldOutItems(browser, { execute: false, progress: {} }), { code: "DOMEGGOOK_STOCK_LIST_CHANGED" });
});

test("a lost response and restart cannot repost, and absence alone cannot clear a pending item", async () => {
  const path = join(await mkdtemp(join(tmpdir(), "stock-pending-")), "pending.json");
  let wrote = 0;
  let applied = false;
  const browser = {
    async read(mode) {
      if (mode === "NONE") return applied ? listed() : listed(row);
      return applied ? listed({ ...row, state: "진행중", quantity: 9999 }) : listed();
    },
    async submit(no, guard) { guard.begin([no]); wrote++; throw new Error("lost response"); },
  };
  const progress = {};
  const run = () => restoreSoldOutItems(browser, { execute: true, quantityGuard: createDomeggookSubmissionGuard(path, accountId), progress });
  await assert.rejects(run(), /lost response/);
  assert.match(progress.stage, /현재수량.*58343580/);
  await assert.rejects(run(), { code: "DOMEGGOOK_STOCK_READBACK" });
  applied = true;
  assert.deepEqual((await run()).reconciled, [itemNo]);
  assert.equal(wrote, 1);
  await assert.rejects(readFile(path), { code: "ENOENT" });
});

test("dry run records all eligible items and skips missing controls, positive or unapproved rows", async () => {
  const rows = [row, { ...row, itemNo: "58343581", quantity: null }, { ...row, itemNo: "58343582", approved: false },
    { ...row, itemNo: "58343583", state: "기간종료" }, { ...row, itemNo: "58343584", quantity: 9999 }];
  const browser = { read: async () => listed(...rows), submit: () => assert.fail("write in dry-run") };
  const result = await restoreSoldOutItems(browser, { execute: false, progress: {} });
  assert.deepEqual(result.candidates, [itemNo]);
  assert.equal(result.skipped.length, 4);
});

const chrome = [process.env.CHROME_BIN, process.platform === "win32" && join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe"),
  "/usr/bin/google-chrome", "/usr/bin/chromium"].find(p => p && existsSync(p));
const openssl = process.platform === "win32" ? join(process.env.ProgramFiles, "Git/usr/bin/openssl.exe") : "/usr/bin/openssl";
test("isolated Chrome recovers the 12-05 egg punch through the real confirm, form POST and both filtered lists", {
  skip: !(chrome && existsSync(openssl)) && "Chrome and OpenSSL required",
  timeout: 90_000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "stock-chrome-"));
  const crt = join(dir, "cert.pem"), key = join(dir, "key.pem");
  execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
    "-days", "1", "-subj", "/CN=www.domeggook.com", "-addext", "subjectAltName=DNS:www.domeggook.com"], { stdio: "ignore", windowsHide: true });
  const spki = new X509Certificate(readFileSync(crt)).publicKey.export({ type: "spki", format: "der" });
  const pin = createHash("sha256").update(spki).digest("base64");
  let qty = 0, wrongPrompt = false, expiredItem = false, ignoredFilter = false;
  const posts = [];
  const server = createServer({ key: readFileSync(key), cert: readFileSync(crt) }, async (req, res) => {
    const url = new URL(req.url, "https://www.domeggook.com");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "POST") {
      const chunks = [];
      for await (const data of req) chunks.push(data);
      posts.push([url.pathname, Buffer.concat(chunks).toString()]);
      if (url.href === post && posts.at(-1)[1] === "mode=setQty&no=58343580&qty=9999") qty = 9999;
      res.end("<p>OK</p>");
      return;
    }
    if (!url.pathname.endsWith("/my_sellList.php")) { res.end(""); return; }
    const mode = url.searchParams.get("mode");
    const filterQty = url.searchParams.get("qty") || "";
    const matches = mode === "OVER" ? expiredItem : mode === "NONE" ? qty === 0
      : mode === "" ? (!filterQty || qty <= Number(filterQty)) : mode === "DONE" && qty === 9999;
    const item = '<tr><td><input type="checkbox" id="itemChk58343580"><input type="hidden" id="itemStatus58343580" value="DONE"></td><td></td><td>SE58343580</td><td>'
      + (qty ? "진행중" : "판매종료") + '</td><td><a href="/main/item/itemView.php?no=58343580">계란 펀칭기</a>'
      + '<form method="post" target="actionFrame" action="my_sellIng.php" onsubmit="return chkSetQty(this);">'
      + '<input name="mode" type="hidden" value="setQty"><input name="no" type="hidden" value="58343580"><input name="qty" type="text" value="'+qty+'"><input type="submit" value="현재수량변경"></form>'
      + '<form method="post" target="actionFrame" action="my_sellIng.php"><input name="mode" value="setAmt"><input name="no" value="58343580"><input name="amt" value="780"><input type="submit" value="판매단가변경"></form></td></tr>';
    res.end('<meta charset="utf-8"><div id="rightMenu"><a href="/main/member/mem_formRegular.php">테스트fixture123(사업자)</a><a href="/logout">로그아웃</a></div>'
      + '<form name="multiExecForUpdate"></form><form name="frmRegistSearch"><input name="mode" value="'+mode+'"><select name="qty"><option value="">전체</option><option value="1000" '+(!ignoredFilter && filterQty === "1000" ? "selected" : "")+'>1,000개 이내</option></select><input name="cat" value="n"><input name="word" value="'+(url.searchParams.has("word") ? itemNo : "")+'"></form>'
      + '총 '+(matches ? 1 : 0)+'개의 상품<table>'+(matches ? item : "")+'</table><iframe name="actionFrame"></iframe>'
      + '<script>function chkSetQty(f){return confirm(' + JSON.stringify(wrongPrompt ? "판매단가를 변경 하겠습니까?" : "현재수량을 9,999개로 변경 하겠습니까?") + ')}</script>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const child = spawn(chrome, ["--headless=new", "--no-first-run", "--no-proxy-server", "--disable-background-networking",
    "--user-data-dir="+dir, "--remote-debugging-port=0", "--ignore-certificate-errors-spki-list="+pin,
    "--host-resolver-rules=MAP www.domeggook.com 127.0.0.1:"+server.address().port+", MAP * ~NOTFOUND", "about:blank"], { windowsHide: true, stdio: "ignore" });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let port;
  for (let i = 0; !port && i < 100; i++) {
    try { port = (await readFile(join(dir, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0]; } catch { await wait(100); }
  }
  assert.ok(port);
  const config = { chromeDebugBaseUrl: "http://127.0.0.1:"+port };
  const version = await (await fetch(config.chromeDebugBaseUrl+"/json/version")).json();
  const session = new CdpSession(version.webSocketDebuggerUrl);
  await session.connect();
  t.after(async () => { await session.send("Browser.close", {}, 500).catch(() => {}); await session.close(); });
  const progress = {};
  const guard = createDomeggookSubmissionGuard(join(dir, "pending.json"), accountId);
  const run = (execute, id = accountId, extra = {}) => runDomeggookPeriodExtension(config, {
    accountId: id, execute, progress, quantityGuard: guard, screenWaitMs: 4000, ...extra,
  });
  const dry = await run(false);
  assert.deepEqual(dry.soldOut.candidates, [itemNo]);
  assert.equal(posts.length, 0);
  await assert.rejects(run(true, "fixture12"), { code: "DOMEGGOOK_ACCOUNT_MISMATCH" });
  wrongPrompt = true;
  const error = await run(true).then(() => assert.fail("wrong dialog accepted"), e => e);
  assert.equal(error.code, "DOMEGGOOK_STOCK_POST_UNCONFIRMED");
  assert.match(domeggookFailureReceipt(error, progress, "execute", new Date().toISOString()).error.message, /현재수량.*58343580/);
  assert.equal(posts.length, 0);
  assert.equal(guard.read(), null);
  wrongPrompt = false;
  const result = await run(true);
  assert.deepEqual(result.soldOut.restored, [{ itemNo, before: 0, after: 9999, responseCode: 200 }]);
  assert.equal(result.verification, "NO_EXPIRED_ITEMS");
  assert.equal(guard.read(), null);
  assert.equal((await run(true)).soldOut.found, 0);
  assert.deepEqual(posts, [["/main/mySell/register/my_sellIng.php", "mode=setQty&no=58343580&qty=9999"]]);
  expiredItem = true;
  await assert.rejects(run(true, accountId, { submissionGuard: { read: () => ({ itemNos: [itemNo] }) } }),
    { code: "DOMEGGOOK_PENDING_SUBMISSION" });
  assert.equal(progress.soldOut.found, 0);
  assert.equal(progress.periodFailure.code, "DOMEGGOOK_PENDING_SUBMISSION");
  assert.equal(posts.length, 1);
  expiredItem = false;
  qty = 1000;
  const extra = { monitorLowStock: true, lowStockGuard: createDomeggookSubmissionGuard(join(dir, "low.json"), accountId) };
  assert.deepEqual((await run(false, accountId, extra)).lowStock.candidates, [itemNo]);
  ignoredFilter = true;
  await assert.rejects(run(true, accountId, extra), { code: "DOMEGGOOK_STOCK_PAGE" });
  assert.equal(posts.length, 1);
  ignoredFilter = false;
  const low = await run(true, accountId, extra);
  assert.deepEqual(low.lowStock.restored, [{ itemNo, before: 1000, after: 9999, responseCode: 200 }]);
  await run(true, accountId, extra);
  assert.equal(posts.length, 2);
  assert.equal(posts[1][1], "mode=setQty&no=58343580&qty=9999");
});

test("low stock snapshots every page before changes and rechecks the 0..1000 boundary", async () => {
  const quantities = [0, 1, 999, 1000, 1001, null];
  const rows = quantities.map((q,i) => ({ ...row, itemNo: String(58343580+i), quantity: q, optionStock: q === null }));
  let scanned = 0;
  const sent = [];
  const guard = { read: () => null, clear() {} };
  const browser = { async read(mode, no, page) {
    if (no === undefined) { scanned++; return { count: 6, rows: rows.slice(page*3, page*3+3) }; }
    const current = rows.find(r => r.itemNo === no);
    if (mode === "LOW_STOCK" && no === rows[1].itemNo) return listed();
    return listed(current);
  }, async submit(no, guard, mode, before) {
    assert.equal(scanned, 2); assert.equal(mode, "LOW_STOCK");
    const current = rows.find(r => r.itemNo === no);
    assert.equal(before, current.quantity); current.quantity=9999; sent.push(no); return 200;
  }};
  const result = await restoreSoldOutItems(browser,{execute:true,lowStock:true,quantityGuard:guard,progress:{}});
  assert.deepEqual(result.restored.map(r=>r.before),[0,999,1000]);
  assert.equal(result.skipped.length,3);
  assert.equal(result.skipped.filter(r=>r.reason==="옵션별 수량 관리").length,1);
  assert.equal(new Set(sent).size,3);
});

test("a pending low-stock request cannot be submitted again through the sold-out pass", async () => {
  const progress = {};
  const pendingGuard = { read: () => ({itemNos:[itemNo]}), clear: () => assert.fail("unverified request cleared") };
  const browser = {
    read: async mode => mode === "NONE" ? listed(row) : listed({...row,quantity:700}),
    submit: () => assert.fail("pending request resubmitted"),
  };
  const soldOut = await restoreSoldOutItems(browser,{execute:true,quantityGuard:{read:()=>null},progress,
    excludedItemNos:pendingGuard.read().itemNos});
  assert.equal(soldOut.skipped.length,1);
  await assert.rejects(restoreSoldOutItems(browser,{execute:true,lowStock:true,quantityGuard:pendingGuard,progress}),
    {code:"DOMEGGOOK_STOCK_READBACK"});
  assert.match(progress.stage,/1,000개 이내.*58343580/);
});
