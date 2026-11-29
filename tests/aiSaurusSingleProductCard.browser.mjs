import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";

// CI installs browser tools separately from the application.
const browserTools = createRequire(resolve(process.argv[2], "package.json"));
const { build } = browserTools("esbuild");
const puppeteer = browserTools("puppeteer-core");

test("AAA506 and AAA496 each have one card through review, production and filter changes", async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: `import {createRoot} from "react-dom/client";
        import Workbench from "./src/app/ai-saurus-bulk-detail/AiSaurusBulkDetailWorkbench";
        createRoot(document.getElementById("root")).render(<Workbench batchId="fixture" />);`,
    },
    bundle: true, write: false, jsx: "automatic", platform: "browser",
    define: {"process.env.NODE_ENV": '"production"', "process.env": "{}"},
  });
  const browser = await puppeteer.launch({
    executablePath: process.argv[3], headless: true, pipe: true, args: ["--no-sandbox"],
  });
  try {
    for (const background of [true, false]) {
      const page = await browser.newPage();
      const products = ["AAA496", "AAA505", "AAA506"].map((model, index) => ({
        id: "p" + index, model, name: ["세탁망", "수납박스", "투명 파우치"][index],
        bCodes: [["BDG6-2"], [], ["BEA7-3"]][index], stage: index === 1 ? "draft" : "running",
        catalogOptions: [], options: [], reviewOptions: [],
        dispatch: index === 1 ? undefined : {
          attempt: (index ? "a" : "b").repeat(64), maxCredits: 13,
          ...(index === 2 ? {providerJobId: "job-506", progress: 5} : {}),
        },
      }));
      const batch = {id: "fixture", revision: 1, products, queuedIds: []};
      const actions = [];
      await page.setRequestInterception(true);
      page.on("request", async req => {
        const path = new URL(req.url()).pathname;
        if (path === "/workbench") return req.respond({contentType: "text/html", body: '<div id="root"></div><script src="/ui.js"></script>'});
        if (path === "/ui.js") return req.respond({contentType: "text/javascript", body: bundle.outputFiles[0].text});
        if (path === "/api/ai-saurus-bulk-detail") {
          if (req.method() === "POST") actions.push(JSON.parse(req.postData()).action);
          return req.respond({contentType: "application/json", body: JSON.stringify({
            connection: "connected", inlineReview: true, backgroundReview: background, batch, batches: [], maxCredits: 13,
          })});
        }
        return req.respond({contentType: "text/html", body: ""});
      });
      await page.evaluateOnNewDocument(() => {
        window.addEventListener("message", event => {
          if (event.data?.channel !== "ops-background-request") return;
          const {id, action} = event.data;
          const reply = action === "read" ? {ok: true, phase: "review", isSingle: true, single: "단품"} : {ok: true};
          window.postMessage({channel: "ops-background-reply", id, reply}, location.origin);
        });
      });
      await page.goto("http://localhost/workbench");
      await page.waitForFunction(() => document.body.innerText.includes("AAA506"));
      const counts = () => page.evaluate(() => ["AAA496", "AAA505", "AAA506"].map(code =>
        document.body.innerText.split(code).length - 1));
      assert.deepEqual(await counts(), [1, 1, 1]);
      const list = 'ul[aria-label="상품별 제작 현황"]';
      const cards = await page.$$(list + " > li");
      assert.equal(cards.length, 3);
      assert.equal(await cards[2].$eval("[role=status]", el => el.innerText), "제작 중 5%");
      assert.ok(await cards[2].$("[data-saurus-spinner]"));
      if (background) {
        const input = await cards[0].waitForSelector("fieldset input");
        await input.click({clickCount: 3});
        await input.type("새 판매명");
        assert.equal(await cards[0].$eval("fieldset button", el => el.disabled), false);
      } else {
        await cards[0].waitForSelector('iframe[title="세탁망 판매 옵션 편집"]');
      }
      const filter = async label => {
        const button = await page.waitForSelector("nav button::-p-text(" + label + ")");
        await button.click();
        await page.waitForFunction(text => document.querySelector('nav button[aria-pressed="true"]')?.textContent === text, {}, label);
      };
      await filter("준비 1");
      assert.deepEqual(await counts(), [0, 1, 0]);
      await filter("진행 중 2");
      assert.deepEqual(await counts(), [1, 0, 1]);
      if (background) assert.equal(await cards[0].$eval("fieldset input", el => el.value), "새 판매명");
      await filter("전체 3");
      assert.deepEqual(await counts(), [1, 1, 1]);
      if (background) {
        await page.reload();
        await page.waitForFunction(() => document.querySelector("fieldset input")?.value === "새 판매명");
        assert.deepEqual(await counts(), [1, 1, 1]);
      }
      assert.ok(actions.every(action => action === "refresh"));
      await page.close();
    }
  } finally { await browser.close(); }
});
