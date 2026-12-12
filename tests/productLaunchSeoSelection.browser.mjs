import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { buildProductLaunchStockStatusIndex } from "../src/lib/productLaunchStockAvailability.ts";
import { queryProductLaunchStockAwareSnapshotPage } from "../src/lib/productLaunchStockAwarePage.ts";
import { buildProductLaunchListIndex } from "../src/lib/productLaunchTrackerListSnapshot.ts";

const tools = createRequire(resolve(process.argv[2], "package.json"));
const puppeteer = tools("puppeteer-core");
const root = new URL("../public/product-launch-tracker-app/", import.meta.url);
const products = [
  { id: "tray", modelNumber: "AAA030", productName: "멀티탭 트레이", optionLocations: [
    { label: "화이트 40cm", barcode: "BDE1-2" }, { label: "블랙40cm", barcode: "BDE1-1" },
  ] },
  { id: "grip", modelNumber: "AAA083", productName: "실리콘 도넛악력기", barcode: "BDD7-3" },
  { id: "sold", modelNumber: "SOLD", productName: "품절 상품", barcode: "BDE1-1" },
].map((item) => ({ ...item, overallStatus: "진행 중", stages: {}, readiness: { ready: true } }));
const index = buildProductLaunchListIndex({ summaries: products });
const stock = buildProductLaunchStockStatusIndex({ rows: [
  { eventId: "1", barcode: "BDE1-1", desiredStatus: "SOLD_OUT", outcome: "SUCCEEDED", occurredAt: "2026-12-01T00:00:00Z" },
] });

test("tracker checks reach the SEO cloud together and explain a mixed sold-out selection", async () => {
  const browser = await puppeteer.launch({ executablePath: process.argv[3], pipe: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (error) => console.error(error.message));
    const masterReads = [];
    const writes = [];
    await page.evaluateOnNewDocument(() => {
      window.alert = window.showToast = (message) => { window.selectionMessage = message; };
      window.open = () => ({
        location: { set href(target) { window.cloudTarget = target; } }, focus() {},
      });
    });
    await page.setRequestInterception(true);
    page.on("request", async (req) => {
      const url = new URL(req.url());
      if (req.method() !== "GET") { writes.push(req.url()); return req.abort(); }
      const json = (body) => req.respond({ contentType: "application/json", body: JSON.stringify(body) });
      if (url.pathname === "/api/product-launch-tracker/optimized") {
        const data = await queryProductLaunchStockAwareSnapshotPage(index,
          Object.fromEntries(url.searchParams), async () => stock);
        return json({ ok: true, stateExists: true, ...data });
      }
      if (url.pathname === "/api/product-launch-tracker/normalized-optimized" && url.searchParams.get("mode") === "item") {
        const id = url.searchParams.get("id");
        masterReads.push(id);
        return json({ ok: true, item: products.find((item) => item.id === id) });
      }
      if (url.pathname === "/tracker/") {
        const html = (await readFile(new URL("index.html", root), "utf8")).replace('src="./app.js"',
          'src="./optimized-app.js"></script><script type="module" src="./seo-title-ledger-handoff.js"');
        return req.respond({ contentType: "text/html", body: html });
      }
      if (/^\/tracker\/[\w./-]+\.(?:m?js|css)$/.test(url.pathname)) {
        const path = url.pathname.slice("/tracker/".length);
        return req.respond({ contentType: path.endsWith(".css") ? "text/css" : "text/javascript",
          body: await readFile(new URL(path, root)) });
      }
      if (url.pathname.startsWith("/keyword-lab-collector/") && url.pathname.endsWith(".mjs")) {
        return req.respond({ contentType: "text/javascript", body: await readFile(new URL(".." + url.pathname, root)) });
      }
      if (req.resourceType() === "script") console.error("Missing fixture module", url.pathname);
      return req.respond({ status: 404 });
    });
    await page.goto("http://tracker.test/tracker/");
    const button = "#seo-title-ledger-handoff-button";
    const check = (id) => '#launch-table-body tr[data-id="' + id + '"] input[type=checkbox]';
    await page.waitForSelector(check("tray"));
    await page.select("#stock-filter", "ALL");
    await page.waitForSelector(check("sold"));
    await page.click(check("tray"));
    await page.click(check("grip"));
    await page.click(check("sold"));
    await page.click(button);
    await page.waitForFunction(() => window.selectionMessage?.includes("SOLD") && window.selectionMessage.includes("품절"));
    assert.deepEqual(masterReads, []);
    assert.equal(await page.evaluate(() => localStorage.getItem("commerceOs.seoBulkCloud.batch.v1")), null);
    await page.click(check("sold"));
    assert.equal(await page.$eval("#selected-count", (el) => el.textContent), "선택 2건");
    await page.click(button);
    await page.waitForFunction(() => window.cloudTarget?.startsWith("/seo-bulk-cloud?"));
    const batch = await page.evaluate(() => JSON.parse(localStorage.getItem("commerceOs.seoBulkCloud.batch.v1")));
    assert.deepEqual(batch.items.map((item) => item.id).sort(), ["grip", "tray"]);
    assert.deepEqual(masterReads.sort(), ["grip", "tray"]);
    assert.deepEqual(writes, []);
  } finally {
    await browser.close();
  }
});
