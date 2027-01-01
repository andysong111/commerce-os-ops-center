import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const tools = createRequire(resolve(process.argv[2], "package.json"));
const browserKit = tools("puppeteer-core");
const esbuild = tools("esbuild");
const app = esbuild.buildSync({
  stdin: {
    contents: [
      'import {createRoot} from "react-dom/client"',
      'import Panel from "./src/app/seo-bulk-cloud/SeoBulkShoplingOneClickControl"',
      'createRoot(document.getElementById("app")).render(<Panel/>)',
    ].join(";"),
    resolveDir: process.cwd(), loader: "tsx",
  },
  jsx: "automatic", tsconfig: "tsconfig.json", write: false, bundle: true,
  define: { "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;

test("SEO 자동운영 버튼 → 준비 → 접수 조회 → 샵플링 인계, 누락·중복·다른 상품 보호", async () => {
  const browser = await browserKit.launch({
    executablePath: process.argv[3], headless: true, args: ["--disable-background-networking", "--disable-extensions"],
  });
  try {
    for (const mode of ["success", "wrongItem", "missing", "prepareOnly", "partial"]) {
      const isolated = await browser.createBrowserContext();
      const page = await isolated.newPage();
      const external = [];
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await page.setRequestInterception(true);
      page.on("request", r => {
        if (r.url() === "https://fixture.invalid/") {
          return r.respond({ status: 200, contentType: "text/html", body: '<meta charset="utf-8"><div id="app"></div>' });
        }
        if (!r.url().endsWith("/favicon.ico")) external.push(r.url());
        return r.abort();
      });
      await page.goto("https://fixture.invalid/");
      await page.evaluate(scenario => {
        window.log = { enqueue: 0, create: [], handed: 0, lookup: [] };
        const candidates = ["a", "b"].map((launchItemId, i) => ({
          launchItemId, modelNumber: "sample" + i, productName: "테스트",
          dispatchToday: scenario !== "prepareOnly" && i === 0,
        }));
        let jobs = [];
        const ok = data => new Response(JSON.stringify({ ok: true, ...data }));
        window.fetch = async (value, init = {}) => {
          const url = new URL(value, location.origin);
          const post = init.body && JSON.parse(init.body);
          if (url.pathname === "/api/seo-listing-lifecycle") {
            return ok({ scheduledRun: { runIds: [], deliveryPreparation: { candidates } } });
          }
          if (url.pathname === "/api/seo-run-jobs") {
            if (post) {
              window.log.enqueue++;
              jobs = post.runs.map(r => ({
                run_id: r.runId, launch_item_id: r.id, batch_id: post.batchId, status: "queued",
                registration_status: "idle", archived_at: null,
              }));
              window.log.runs = post.runs;
              if (scenario === "wrongItem") jobs[0].launch_item_id = "other";
              if (scenario === "partial") jobs.pop();
              return ok({ requestedCount: 2, jobs, missing: [], excluded: scenario === "partial" ? ["b 품절"] : [] });
            }
            const ids = url.searchParams.getAll("runId");
            if (ids.length) window.log.lookup.push(ids);
            // Simulate a global list that cannot see this batch.
            return ok({ jobs: scenario === "missing" ? [] : jobs.filter(j => ids.includes(j.run_id)) });
          }
          if (url.pathname === "/api/shopling-market-auto-orchestration") {
            if (!post) return ok({ orchestrations: [] });
            window.log.create.push(post.runIds);
            return ok({ orchestrationId: "offline", handoffToken: post.handoffToken, acceptedCount: post.runIds.length });
          }
          throw Error("Unexpected route " + url.pathname);
        };
        window.addEventListener("message", ({ data }) => {
          if (!/market-auto-(probe|handoff)-v0351$/.test(data?.type)) return;
          if (data.type.includes("handoff")) window.log.handed++;
          window.postMessage({ type: data.type.replace("-v0351", "-ack-v0351"),
            requestId: data.requestId, ok: true, version: "0.3.51" }, location.origin);
        });
      }, mode);
      await page.addScriptTag({ content: app });
      await page.waitForFunction(() => [...document.querySelectorAll("button")].some(b =>
        !b.disabled && b.textContent.includes("오늘 자동운영 1번 실행")));
      await page.evaluate(() => {
        const button = [...document.querySelectorAll("button")].find(b => b.textContent.includes("오늘 자동운영 1번 실행"));
        button.click();
        button.click();
      });
      await page.waitForFunction(() => window.log.enqueue > 0 &&
        !document.body.innerText.includes("오늘 작업 준비·연결 중"), { timeout: 8000 });
      const { log, text } = await page.evaluate(() => ({ log: window.log, text: document.body.innerText }));
      assert.equal(log.enqueue, 1, mode);
      assert.equal(log.runs[1].autoQueueShoplingRegistration, false);
      if (["success", "partial"].includes(mode)) {
        assert.deepEqual(log.lookup, [[log.runs[0].runId]], text);
        assert.deepEqual(log.create, log.lookup, text);
        assert.equal(log.handed, 1);
        if (mode === "partial") assert.match(text, /b 품절/);
      } else {
        assert.deepEqual(log.create, [], text);
        assert.equal(log.handed, 0, mode);
        assert.match(text, mode === "prepareOnly" ? /준비 목록/ : /기존 접수|인계를 보류/);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      await isolated.close();
    }
  } finally {
    await browser.close();
  }
});
