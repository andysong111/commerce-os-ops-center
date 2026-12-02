import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { cardQueueFixture, serveCardQueue } from "./fixtures/shopling-card-queue.mjs";

const tools = createRequire(path.join(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser", "package.json"));
const { build } = tools("esbuild"), { chromium } = tools("playwright");
const built = await build({ stdin: { contents: `
  import { acquireShoplingTurn } from "./src/lib/shoplingCardTurn";
  window.start = async (kind, key) => {
    window.turn = await acquireShoplingTurn(kind, key, key, note => { window.note = note; }, () => true);
    window.entered = true;
  };
`, resolveDir: process.cwd() }, bundle: true, write: false, platform: "browser" });
const update = cardQueueFixture();
const server = createServer(async (req, res) => {
  if (req.url === "/api/shopling-card-queue") return serveCardQueue(req, res, update);
  if (req.url === "/app.js") { res.setHeader("content-type", "application/javascript"); return res.end(built.outputFiles[0].text); }
  res.end('<script src="/app.js"></script>');
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({ headless: true, executablePath: process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE });
try {
  const context = await browser.newContext(), other = await browser.newContext();
  const [stock, next, third] = await Promise.all([context.newPage(), context.newPage(), other.newPage()]);
  const url = "http://127.0.0.1:" + server.address().port;
  await Promise.all([stock, next, third].map(p => p.goto(url)));
  await stock.evaluate(() => window.start("stock","soldout:A"));
  await stock.evaluate(async () => {
    await window.turn.begin();
    window.turn.observeStock({jobId:"dispatch-1",barcode:"BBA1-1",desiredStatus:"SOLD_OUT"});
    await window.turn.close();
  });
  await next.evaluate(() => { void window.start("receipt","onsale:B"); });
  await next.waitForFunction(() => window.note?.includes("앞선 요청 1건"));
  await third.evaluate(() => { void window.start("price","price:month"); });
  await third.waitForFunction(() => window.note?.includes("앞선 요청 2건"));
  // No worker completion on close. Recover the original job via ping on another tab of the same profile.
  await stock.close();
  await next.evaluate(() => {
    window.replayJob = "wrong-dispatch";
    window.addEventListener("message", ({data}) => {
      if (data.type !== "COMMERCE_OS_SHOPLING_STOCK_SYNC_EXTENSION_PING") return;
      const job = {jobId:window.replayJob, barcode:"BBA1-1", desiredStatus:"SOLD_OUT"};
      window.postMessage({type:"COMMERCE_OS_SHOPLING_STOCK_SYNC_RESULT", __commerceOsStockSyncBridgeHF27:true,
        job, jobId:job.jobId, finishedAt:Date.now(), outcome:"SUCCEEDED"}, location.origin);
      window.postMessage({type:"COMMERCE_OS_SHOPLING_STOCK_SYNC_STATUS",statusProbeOk:true,idleConfirmed:true,active:null},location.origin);
      window.replays = (window.replays || 0) + 1;
    });
  });
  await next.waitForFunction(() => window.replays >= 1);
  assert.equal(await next.evaluate(() => !!window.entered), false);
  assert.equal(await third.evaluate(() => !!window.entered), false);
  await next.evaluate(() => { window.replayJob = "dispatch-1"; });
  await next.waitForFunction(() => window.entered);
  assert.equal(await third.evaluate(() => !!window.entered), false);
  await next.evaluate(() => window.turn.close());
  await third.waitForFunction(() => window.entered);
  await third.evaluate(() => window.turn.close());
  console.log("PASS · three cards, two browser profiles, FIFO and exact receipt recovery after tab close · no Shopling writes");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
