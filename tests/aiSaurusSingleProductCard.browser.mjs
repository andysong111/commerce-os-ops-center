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
      const requests = [];
      let quality = false;
      await page.setRequestInterception(true);
      page.on("request", async req => {
        const path = new URL(req.url()).pathname;
        if (path === "/workbench") return req.respond({contentType: "text/html", body: '<div id="root"></div><script src="/ui.js"></script>'});
        if (path === "/ui.js") return req.respond({contentType: "text/javascript", body: bundle.outputFiles[0].text});
        if (path === "/api/ai-saurus-bulk-detail") {
          if (req.method() === "POST") {
            const body = JSON.parse(req.postData());
            actions.push(body.action);
            requests.push(body);
            if (body.action === "gallery") {
              const images = ["대표", "부가 1", "상세 첫 이미지"].map((label,index) => ({
                role:["main","sub","hook"][index], url:"/preview/"+index, label, reason:"공급 원본과 형태 비교", failed:index !== 1,
              }));
              return req.respond({contentType:"application/json",body:JSON.stringify({version:"review-1",continueVersion:"images-1",summary:"검수 결과",
                images:body.jobId === "job-496" ? images : [], resumeAnalysis: body.jobId === "job-506"})});
            }
            if (body.action === "correct" || body.action === "use_images" || body.action === "resume_analysis") {
              return req.respond({contentType:"application/json", body:'{"ok":true}'});
            }
            if (quality && body.action === "enqueue") batch.queuedIds = ["p1"];
          }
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
      if (background) {
        // Real incident: two stopped provider jobs must not lock the third product's collection.
        quality = true;
        Object.assign(products[0].dispatch, {providerJobId:"job-496",attention:"quality",progress:95});
        Object.assign(products[2].dispatch, {attention:"analysis"});
        products[1].stage = "waiting_connection";
        await page.reload();
        const gallery = await page.waitForSelector('section[aria-label="이미지 품질 검수"]');
        await gallery.waitForSelector("img");
        assert.equal((await gallery.$$("img")).length,3);
        const failed = await gallery.$$('input[type="checkbox"]');
        assert.equal(failed.length,2);
        assert.equal(await failed[0].evaluate(el => el.checked),false);
        await failed[1].click();
        const useImages = "button::-p-text(현재 이미지로 상세페이지 제작 계속)";
        assert.equal(await (await gallery.waitForSelector(useImages)).evaluate(el => el.disabled),true);
        await (await gallery.waitForSelector("button::-p-text(선택한 이미지 1장 다시 제작)")).click();
        await gallery.waitForSelector("p::-p-text(부분 재제작을 접수했습니다)");
        assert.deepEqual(requests.filter(row => row.action === "correct"), [
          {action:"correct",batchId:"fixture",itemIds:["p0"],jobId:"job-496",version:"review-1",roles:["hook"]},
        ]);
        await page.reload();
        const reopened = await page.waitForSelector('section[aria-label="이미지 품질 검수"]');
        await (await reopened.waitForSelector(useImages)).click();
        await reopened.waitForSelector("p::-p-text(상세페이지 조립을 접수했습니다)");
        assert.deepEqual(requests.filter(row => row.action === "use_images"), [
          {action:"use_images",batchId:"fixture",itemIds:["p0"],jobId:"job-496",version:"images-1",roles:[]},
        ]);
        assert.equal((await page.$$("[data-saurus-spinner]")).length,0);
        const analysis = await page.waitForSelector('section[aria-label="분석 복구"]');
        await (await analysis.waitForSelector("button::-p-text(저장된 옵션으로 분석 재개)")).click();
        await analysis.waitForSelector("p::-p-text(기존 작업의 분석 재개를 접수했습니다)");
        assert.equal(requests.filter(row => row.action === "resume_analysis")[0].jobId,"job-506");
        const enqueue = await page.waitForSelector("button::-p-text(선택 상품 수집 대기열에 추가)");
        assert.equal(await enqueue.evaluate(el => el.disabled),false);
        await enqueue.click();
        await page.waitForFunction(() => document.body.innerText.includes("수집 순서 대기"));
        assert.deepEqual(requests.filter(row => row.action === "enqueue")[0].edits,[{id:"p1",options:[]}]);
      }
      await page.close();
    }
  } finally { await browser.close(); }
});
