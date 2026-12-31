import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";

// CI installs browser tools separately from the application.
const browserTools = createRequire(resolve(process.argv[2] || process.env.OPS_QA_TOOLS, "package.json"));
const { build } = browserTools("esbuild");
const puppeteer = browserTools("puppeteer-core");

function workbenchBundle(entry) {
  return build({
    stdin: {
      resolveDir: process.cwd(), loader: "tsx",
      contents: entry ?? `import {createRoot} from "react-dom/client";
        import Workbench from "./src/app/ai-saurus-bulk-detail/AiSaurusBulkDetailWorkbench";
        createRoot(document.getElementById("root")).render(<Workbench batchId="fixture" />);`,
    },
    bundle: true, write: false, jsx: "automatic", platform: "browser",
    define: {"process.env.NODE_ENV": '"production"', "process.env": "{}"},
  });
}

test("AAA508 compares original 1688 pack sizes before payment and stops changed source values", async () => {
  const single = "【单网灰色 单包装】零售/代发拍此选项";
  const bulk = "【单网灰色 大包装】10个起拍";
  const bundle = await workbenchBundle(`import {createRoot} from "react-dom/client";
    import {BackgroundProductCard} from "./src/app/ai-saurus-bulk-detail/BackgroundReviews";
    const status = window.fixture;
    const product = {model:"AAA508",name:"강아지바운서",id:"fixture",stage:"running",
      reviewOptions:[{sourceName:status.groups[0].values[1].sourceName,saleName:"단품 그레이"}],
      dispatch:{attempt:"a".repeat(64),maxCredits:13}};
    createRoot(document.getElementById("root")).render(<BackgroundProductCard product={product}
      batchId="mock" status={status} verifyBridge={async()=>{}} busy={false} />);`);
  const browser = await launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.setRequestInterception(true);
    page.on("request", req => {
      if (req.url() === "http://localhost/card") return req.respond({contentType:"text/html",body:'<meta charset="utf-8"><div id="root"></div>'});
      return req.abort();
    });
    await page.goto("http://localhost/card");
    await page.evaluate((bulk,single) => {
      window.fixture = {ok:true,phase:"review",ready:true,isSingle:false,groups:[{
        id:"group_1",sourceName:"颜色",displayName:"색상",random:false,color:true,
        values:[bulk,single].map((sourceName,i)=>({sourceName,displayName:"그레이",selected:i===0,id:String(i),imageUrl:""}))
      }]};
      window.actions=[];
      window.addEventListener("message",({data})=>{
        if (data?.channel!=="ops-background-request") return;
        window.actions.push(data.action);
        const reply=structuredClone(window.fixture);
        // Even matching IDs and display names must not authorize a changed source.
        reply.groups[0].values[0].sourceName="다른 포장";
        window.postMessage({channel:"ops-background-reply",id:data.id,reply},location.origin);
      });
    },bulk,single);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.waitForSelector("[data-option-mismatch]");
    const warning = await page.$eval("[data-option-mismatch]",n=>n.innerText);
    assert.ok(warning.includes(single) && warning.includes(bulk));
    const checks = await page.$$('input[aria-label$="판매 선택"]');
    assert.equal(checks.length,2);
    await checks[1].click();
    assert.ok(await page.$("[data-option-mismatch]"));
    await checks[0].click();
    await page.waitForSelector("[data-option-mismatch]",{hidden:true});
    await checks[0].click();
    await checks[1].click();
    assert.deepEqual(await page.evaluate(()=>window.actions),[]);
    await page.evaluate(()=>[...document.querySelectorAll("button")].find(b=>b.innerText.includes("검토 완료")).click());
    await page.waitForSelector('[data-issue-code="OPS-CHANGED"]');
    assert.deepEqual(await page.evaluate(()=>window.actions),["apply","read"]);
  } finally {await browser.close();}
});

test("AAA508 shows the audience hold without suggesting assembly or a paid retry", async () => {
  const bundle = await workbenchBundle(`import {createRoot} from "react-dom/client";
    import Panel from "./src/app/ai-saurus-bulk-detail/OpsQualityPanel";
    createRoot(document.getElementById("root")).render(<Panel batchId="fixture"
      item={{id:"p508",dispatch:{providerJobId:"job-508",attention:"quality"}}}/>);`);
  const browser = await launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    const actions = [];
    await page.setRequestInterception(true);
    page.on("request", req => {
      if (req.url() === "http://localhost/qa") return req.respond({contentType:"text/html",body:'<meta charset="utf-8"><div id="root"></div>'});
      if (req.method() !== "POST") return req.abort();
      actions.push(JSON.parse(req.postData()).action);
      return req.respond({contentType:"application/json",body:JSON.stringify({version:"held",continueVersion:"",
        summary:"반려동물용 상품이 유아용으로 분석되어 조립을 중단했습니다.",
        images:Array.from({length:9},(_,i)=>({role:String(i),label:"사진"+i,failed:false,reason:"",url:"/fixture"}))})});
    });
    await page.goto("http://localhost/qa");
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.waitForSelector('[role="alert"]');
    assert.match(await page.$eval('[role="alert"]',el=>el.innerText),/조립 보류[\s\S]*유아용/);
    assert.equal((await page.$$("img")).length,9);
    assert.deepEqual(await page.$$eval("button",els=>els.map(el=>el.innerText)),["검수 결과 새로고침"]);
    const refresh = page.waitForResponse(response => response.request().method() === "POST");
    await page.click("button");
    await refresh;
    await page.waitForSelector('[role="alert"]');
    assert.deepEqual(actions,["gallery","gallery"]);
  } finally {await browser.close();}
});

test("AAA508 dog repair sends three bound roles once without starting another job", async () => {
  const bundle = await workbenchBundle(`import {createRoot} from "react-dom/client";
    import Panel from "./src/app/ai-saurus-bulk-detail/OpsQualityPanel";
    createRoot(document.getElementById("root")).render(<Panel batchId="fixture"
      item={{id:"p508",dispatch:{providerJobId:"job-508",attention:"quality"}}}/>);`);
  const browser = await launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    const calls = [], version = "pet-"+"a".repeat(43);
    const roles = ["checkpoint_detail_hook","checkpoint_detail_usage_filler_1","checkpoint_detail_usage_filler_2"];
    await page.setRequestInterception(true);
    page.on("request",req=>{
      if (req.url()==="http://localhost/qa") return req.respond({contentType:"text/html",body:'<meta charset="utf-8"><div id="root"></div>'});
      if (req.method()!=="POST") return req.abort();
      const data=JSON.parse(req.postData()); calls.push(data);
      const response=data.action==="gallery" ? {version,petRoles:calls.length===1 ? [...roles,"other"] : roles,summary:"",
        images:Array.from({length:9},(_,i)=>({role:roles[i]??String(i),label:"사진"+i,failed:false,reason:"",url:"/fixture"}))} : {ok:true};
      return req.respond({contentType:"application/json",body:JSON.stringify(response)});
    });
    await page.goto("http://localhost/qa");
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.waitForSelector('[role="alert"]');
    assert.deepEqual(await page.$$eval("button",els=>els.map(el=>el.innerText)),["검수 결과 새로고침"]);
    await page.click("button");
    await page.waitForFunction(()=>document.body.innerText.includes("반려견용 3장 보정"));
    const body=await page.$eval("body",e=>e.innerText);
    assert.match(body,/추가 크레딧 0.*외부 AI 비용/);
    assert.equal(body.split("강아지 장면으로 교체").length-1,3);
    assert.equal(body.split("기존 이미지 유지").length-1,6);
    assert.equal((await page.$$("input")).length,0);
    await page.evaluate(()=>{const b=[...document.querySelectorAll("button")].find(e=>e.textContent.includes("3장 보정"));b.click();b.click();});
    await page.waitForFunction(()=>document.body.innerText.includes("재제작을 접수"));
    assert.deepEqual(calls.map(c=>c.action),["gallery","gallery","correct"]);
    assert.deepEqual(calls[2],{action:"correct",batchId:"fixture",itemIds:["p508"],jobId:"job-508",version,roles});
  } finally {await browser.close();}
});

test("AAA508 recheck keeps existing images and submits only the separate audit version",async()=>{
  const bundle=await workbenchBundle(`import {createRoot} from "react-dom/client";
    import Panel from "./src/app/ai-saurus-bulk-detail/OpsQualityPanel";
    createRoot(document.getElementById("root")).render(<Panel batchId="batch"
      item={{id:"item",dispatch:{providerJobId:"prior",attention:"quality"}}}/>);`);
  const browser=await launch();
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(6000);
    const calls=[], audit="audit-"+"z".repeat(43), hook="checkpoint_detail_hook";
    await page.setRequestInterception(true);
    page.on("request",req=>{
      if (req.url()==="http://localhost/qa") return req.respond({contentType:"text/html",body:'<meta charset="utf-8"><div id="root"></div>'});
      if (req.method()!=="POST") return req.abort();
      calls.push(JSON.parse(req.postData()));
      return req.respond({contentType:"application/json",body:JSON.stringify({version:"old",coverAuditVersion:audit,
        summary:"연령 확인 필요",images:[{role:hook,url:"/test",label:"첫 이미지",reason:"검수",failed:true}]})});
    });
    await page.goto("http://localhost/qa");
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.waitForSelector("input");
    await page.click("input");
    const blocked=()=>page.evaluate(()=>[...document.querySelectorAll("button")].find(b=>b.innerText.includes("그대로 재검수")).disabled);
    assert.equal(await blocked(),true);
    await page.click("input");
    assert.equal(await blocked(),false);
    await page.evaluate(()=>{const btn=[...document.querySelectorAll("button")].find(b=>b.innerText.includes("그대로 재검수"));btn.click();btn.click()});
    await page.waitForFunction(()=>document.body.innerText.includes("사진 변경 없이 재검수를 접수"));
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1],{action:"correct",batchId:"batch",itemIds:["item"],jobId:"prior",version:audit,roles:[hook]});
  } finally {await browser.close();}
});

function launch() {
  return puppeteer.launch({
    executablePath: process.argv[3] || process.env.OPS_QA_CHROME, headless: true, pipe: true,
    args:process.platform === "linux" ? ["--no-sandbox"] : [],
  });
}

test("AAA506 and AAA496 each have one card through review, production and filter changes", async () => {
  const bundle = await workbenchBundle();
  const browser = await launch();
  try {
    for (const background of [true, false]) {
      const page = await browser.newPage();
      const products = ["AAA496", "AAA505", "AAA506"].map((model, index) => ({
        id: "p" + index, model, name: ["세탁망", "수납박스", "투명 파우치"][index],
        bCodes: [["BDG6-2"], [], ["BEA7-3"]][index], stage: index === 1 ? "draft" : "running",
        sourceUrl:"https://detail.1688.com/offer/" + (12000 + index) + ".html",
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
        if (path === "/workbench") return req.respond({contentType: "text/html", body: '<meta charset="utf-8"><div id="root"></div><script src="/ui.js"></script>'});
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

test("missing Studio, product failure and lost confirm never reopen, resubmit or hide independent work",async()=>{
  const bundle=await workbenchBundle();
  const browser=await launch();
  try {
    const page=await browser.newPage();
    page.setDefaultTimeout(7000);
    const events=[],errors=[];
    let scenario = "recovery";
    page.on("pageerror",e=>errors.push(e.message));
    const products = Array.from({length:6},(_,i)=>({
      id:"p"+i,model:"SKU"+i,name:"품목"+i,stage:i<4?"running":"draft",
      sourceUrl:i===4?"https://wrong.invalid":("https://detail.1688.com/offer/123"+i+".html"),
      options:[],catalogOptions:[],reviewOptions:[],
      ...(i<4?{dispatch:{attempt:String(i).repeat(64),maxCredits:13}}:{}),
    }));
    const batch={id:"fixture",revision:5,products,queuedIds:[]};
    await page.setRequestInterception(true);
    page.on("request", req=>{
      const path=new URL(req.url()).pathname;
      if(path==="/ui.js") return req.respond({contentType:"text/javascript",body:bundle.outputFiles[0].text});
      if(path==="/workbench") return req.respond({contentType:"text/html",body:'<meta charset="utf-8"><div id="root"></div><script src="/ui.js"></script>'});
      if(path!=="/api/ai-saurus-bulk-detail") return req.respond({status:404});
      let launchUrl;
      if(req.method()==="POST") {
        const body=JSON.parse(req.postData());
        events.push(body);
        if(body.action==="resume") launchUrl="fixture-only";
        if(body.action==="start" && scenario==="lost") return req.respond({status:503,contentType:"text/html",body:"unavailable"});
        if(body.action==="prepare") {
          batch.revision++;
          products[0].stage="waiting_connection";
        }
        if(body.action==="start" && scenario==="success") {
          batch.revision++;
          products[0].stage="running";
          products[0].dispatch={attempt:"f".repeat(64),maxCredits:13,startedAt:new Date().toISOString()};
          launchUrl="fixture-only";
        }
      }
      return req.respond({contentType:"application/json",body:JSON.stringify({
        batch,batches:[],launchUrl,connection:"connected",backgroundReview:true,inlineReview:true,maxCredits:13,importerVersion:"0.4.66",
      })});
    });
    await page.evaluateOnNewDocument(()=>{
      window.rpc=[];
      window.version="0.4.66";
      window.addEventListener("message",e=>{
        if(e.data?.channel!=="ops-background-request") return;
        const {action,id,attempt}=e.data;
        window.rpc.push([action,attempt]);
        let reply={ok:true};
        if(action==="ping") reply.version=window.version;
        if(action==="read" && attempt[0]==="f") reply={ok:true,phase:"review",isSingle:true,single:"판매명",ready:true};
        else if(action==="read") reply=[
          {ok:true,phase:"missing"},{ok:true,phase:"failed",message:"AIS-1688-202"},
          {ok:false,message:"1688 로그인이 필요합니다."},{ok:true,phase:"review",isSingle:true,single:"단품",ready:true},
        ][Number(attempt[0])];
        if(action==="apply") reply.phase="review";
        if(action==="confirm") reply=attempt[0]==="f" ? {ok:true,phase:"started"} : {ok:false,message:"connection lost"};
        window.postMessage({channel:"ops-background-reply",id,reply},location.origin);
        if(action==="ping" && window.doubleImporter) window.postMessage({
          channel:"ops-background-reply",id,reply:{ok:true,version:"0.4.68"},
        },location.origin);
      });
    });
    await page.goto("http://localhost/workbench");
    const issue = code=>page.waitForSelector('[data-issue-code="'+code+'"]').catch(async e=>{
      const cards = await page.$$eval("article",nodes=>nodes.map(n=>[n.dataset.productId,n.dataset.saurusPhase,n.querySelector("[data-issue-code]")?.dataset.issueCode]));
      assert.fail(e.message+" "+JSON.stringify({cards,errors}));
    });
    const click = async label=>(await page.waitForSelector('button::-p-text('+label+')')).click();
    await issue("OPS-MISSING");
    await issue("AIS-1688-202");
    await issue("AIS-1688-101");
    await issue("AIS-1688-207");
    await page.waitForFunction(()=>window.rpc.filter(([a])=>a==="read").length>=8);
    assert.ok(events.length && events.every(r=>r.action==="refresh"));
    assert.equal(await page.evaluate(()=>window.rpc.some(([a])=>a==="open")),false);
    await click("같은 상품 수집 창 다시 열기");
    await page.waitForFunction(()=>window.rpc.some(([a])=>a==="open"));
    assert.deepEqual(events.filter(r=>r.action==="resume").map(r=>r.itemIds),[["p0"]]);
    assert.deepEqual(await page.evaluate(()=>window.rpc.filter(([a])=>a==="open")),[["open","0".repeat(64)]]);
    await click("검토 완료 · 제작 시작");
    await issue("OPS-PENDING");
    assert.equal(await page.evaluate(()=>window.rpc.filter(([a])=>a==="confirm").length),1);
    await page.reload();
    await issue("OPS-PENDING");
    await issue("AIS-1688-202");
    assert.equal(await page.$("fieldset"),null);
    await page.evaluate(()=>{ window.version="0.4.69"; });
    await click("링크 확인된 1개만 수집");
    await issue("OPS-VERSION");
    await click("Importer 연결 검사");
    await page.waitForFunction(()=>document.body.innerText.includes("현재 응답 0.4.69") &&
      [...document.querySelectorAll("button")].some(b=>b.innerText==="Importer 연결 검사" && !b.disabled));
    assert.equal((await page.$$('[data-issue-code="OPS-VERSION"]')).length,1);
    await page.evaluate(()=>{window.version="0.4.66";window.doubleImporter=true;});
    await click("링크 확인된 1개만 수집");
    await issue("OPS-MULTIPLE");
    assert.equal((await page.$$('[data-issue-code="OPS-MULTIPLE"]')).length,1);
    assert.equal(events.some(r=>r.action==="enqueue"),false);
    await page.evaluate(()=>{window.doubleImporter=false;});
    await click("링크 확인된 1개만 수집");
    await page.waitForFunction(()=>document.body.innerText.includes("수집 대기열에 추가했습니다"));
    assert.deepEqual(events.filter(r=>r.action==="enqueue").map(r=>r.edits),[[{id:"p5",options:[]}]]);
    assert.equal(await page.evaluate(()=>window.rpc.some(([a])=>a==="confirm")),false);
    // A newly requested normal product can still progress from the same workbench.
    scenario="success";
    products.splice(0,products.length,products[5]);
    await page.reload();
    await click("Importer 연결 검사");
    await page.waitForFunction(()=>document.body.innerText.includes("연결됨 0.4.66"));
    await click("선택 상품 1688 정보 수집");
    await page.waitForSelector("fieldset input");
    await page.evaluate(()=>{window.doubleImporter=true;});
    await click("검토 완료 · 제작 시작");
    await issue("OPS-MULTIPLE");
    assert.equal(await page.evaluate(()=>window.rpc.some(([a])=>a==="apply" || a==="confirm")),false);
    await page.evaluate(()=>{window.doubleImporter=false;});
    await click("Importer 연결 검사");
    await page.waitForFunction(()=>document.body.innerText.includes("연결됨 0.4.66"));
    await page.waitForSelector("fieldset input");
    assert.deepEqual(events.filter(r=>r.action==="start").map(r=>r.itemIds),[["p5"]]);
    assert.equal(await page.evaluate(()=>window.rpc.some(([a])=>a==="confirm")),false);
    await click("검토 완료 · 제작 시작");
    await page.waitForFunction(()=>window.rpc.some(([a])=>a==="confirm"));
    await issue("OPS-PENDING");
    products[0].dispatch.providerJobId="job-normal";
    products[0].dispatch.progress=36;
    await click("기존 작업 상태 확인");
    await page.waitForFunction(()=>document.body.innerText.includes("제작 중 36%"));
    assert.deepEqual(await page.evaluate(()=>window.rpc.filter(([a])=>a==="confirm")),[["confirm","f".repeat(64)]]);
    // Losing an automatic queue start must not lead to a second POST on the next tick.
    scenario="lost";
    products.push({...products[0],dispatch:undefined,stage:"waiting_connection",id:"p6"});
    batch.queuedIds=["p6"];
    await page.reload();
    await issue("OPS-REPLY");
    await page.waitForFunction(()=>window.rpc.filter(([a])=>a==="ping").length>=2,{timeout:13000});
    assert.deepEqual(events.filter(r=>r.action==="start").map(r=>r.itemIds),[["p5"],["p6"]]);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
