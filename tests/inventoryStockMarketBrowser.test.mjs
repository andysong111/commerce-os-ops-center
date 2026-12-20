import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import ts from "typescript";

const require = createRequire(import.meta.url);
const compile = (file) =>
  ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
function load(file) {
  const exports = {};
  new Function("exports", "require", compile(file + ".ts"))(exports, (id) => {
    if (id.startsWith("@/")) return load(path.resolve("src", id.slice(2)));
    if (id.startsWith(".")) return load(path.resolve(path.dirname(file), id));
    return require(id);
  });
  return exports;
}
async function chromeTest(source, html = "") {
  const dir = await mkdtemp(path.join(tmpdir(), "stock-readback-"));
  try {
    const file = path.join(dir, "fixture.html");
    await writeFile(
      file,
      '<!doctype html><meta charset="utf-8"><output></output>' + html + '<script src="fixture.js"></script>',
    );
    await writeFile(
      path.join(dir, "fixture.js"),
      'const output=document.querySelector("output");window.onerror=e=>output.textContent=JSON.stringify({error:String(e)});(async()=>{' +
        source +
        "})().catch(e=>output.textContent=JSON.stringify({error:String(e),stack:e.stack}));",
    );
    const chrome =
      process.env.CHROME_BIN ||
      (process.platform === "win32"
        ? path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe")
        : "google-chrome");
    const proc = spawnSync(
      chrome,
      [
        "--headless",
        "--disable-gpu",
        "--disable-background-networking",
        "--no-first-run",
        "--user-data-dir=" + path.join(dir, "profile"),
        "--virtual-time-budget=6000",
        "--dump-dom",
        pathToFileURL(file).href,
      ],
      { encoding: "utf8", timeout: 45000 },
    );
    assert.ifError(proc.error);
    assert.equal(proc.status, 0, proc.stderr);
    const result = JSON.parse(proc.stdout.match(/<output>([^<]+)<\/output>/)?.[1] || "null");
    assert.ok(result, proc.stdout.slice(0, 400));
    assert.equal(result.error, undefined, JSON.stringify(result));
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
}

test("HF109 package: scoped A21 search, KST clock, adjacent failure, missing code, partial results and zero sends", async () => {
  const route = load("src/app/api/shopling-stock-state-sync/download-hf109/route");
  const zip = new Uint8Array(await (await route.GET(new Request("http://localhost/download"))).arrayBuffer());
  const files = unzipSync(zip),
    manifest = JSON.parse(strFromU8(files["manifest.json"]));
  assert.equal(manifest.version, "0.6.69");
  assert.ok(manifest.content_scripts.some((x) => x.js?.includes("market-check-ops.js")));
  assert.ok(files["market-check-ops.js"]);
  const worker = strFromU8(files[manifest.background.service_worker]);
  const start = worker.indexOf("async function readList(keys, url)");
  assert.ok(start > 0);
  const read = worker.slice(start, worker.indexOf("async function observe(keys)", start));
  assert.doesNotMatch(read, /\.submit\(|requestSubmit|mallMdfy|popup|\.remove\(/i);
  const form =
    '<form method="post"><input name="srch_txt"><select name="srch_tp"><option>샵플링상품코드</option></select>' +
    '<select name="srch_match"><option>정확</option><option value="or">OR 검색</option></select>' +
    '<select name="row_cnt"><option>100</option><option>200</option><option>500</option></select>' +
    '<input id="all_srch_no_term_btn" name="all" type="checkbox"></form>';
  const after = form
    .replace('name="srch_txt"', 'name="srch_txt" value="119841,119842"')
    .replace('value="or"', 'selected value="or"')
    .replace('name="all"', 'checked name="all"');
  const row = (values) => "<tr>" + values.map((t) => "<td>" + t + "</td>").join("") + "</tr>";
  const r = (key, id, flag, code) =>
    row([
      "1",
      '<input type="checkbox" name="prod_join_chk[]" value="' + id + '">',
      id + " 승인",
      "판매자",
      "<a>" + key + "</a> 모델 <a>" + code + "</a>",
      "",
      "상품",
      "1000",
      "품절 미사용 -",
      "B",
      "20261028 12:01 20261028 12:02 20261220 21:15",
      "",
      "상태 a***1",
      "일반 O 옵션 O 상태 " + flag,
    ]);
  const fixture =
    after +
    " 총 조회수 2건 <table>" +
    row([
      "",
      "",
      "상품연동번호",
      "쇼핑몰명",
      "샵플링상품코드",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "최종 전송 실패 여부",
    ]) +
    r("119841", "123", "O", "GS123") +
    r("119842", "124", "X", "124") +
    row(["전송 실패내용", "[999] 쇼핑몰 상품코드가 없습니다."]) +
    "</table>";
  const result = await chromeTest(
    'await new Promise(r=>window.addEventListener("load",r,{once:true}));' +
      'const location=new URL("https://kt.shopling.co.kr/prodlinkage/goods_prod_join_list.phtml#owned");' +
      "let body=" +
      JSON.stringify(fixture) +
      ";let sends=0,queries=0;document.onsubmit=()=>{sends++;return false;};" +
      'const fetch=async(url,o)=>{if(url.pathname!==location.pathname || o.method!=="POST" || o.body.get("srch_match")!=="or" || o.body.get("row_cnt")!=="500" || o.body.has("prod_join_chk[]")) throw Error("wrong search");queries++;return {ok:true,url:url.href,arrayBuffer:()=>new TextEncoder().encode(body).buffer};};' +
      read +
      'const keys=["119841","119842"];const good=await readList(keys,location.href);body=body.replace("조회수 2건","조회수 3건");const partial=await readList(keys,location.href);' +
      'const wrong=await readList(keys,"unowned");output.textContent=JSON.stringify({good,partial,wrong,sends,queries});',
    form,
  );
  assert.equal(result.sends, 0);
  assert.equal(result.queries, 2);
  assert.equal(result.good.rows?.length, 2, JSON.stringify(result));
  assert.equal(result.good.rows[0].flag, "O");
  assert.equal(result.good.rows[1].flag, "X");
  assert.equal(result.good.rows[0].time, Date.parse("2026-12-20T21:15:00+09:00"));
  assert.match(result.good.rows[1].failure, /상품코드가 없습니다/);
  assert.equal(result.wrong.error, "scope");
  assert.equal(result.partial.error, "scope");
});

test("stock panel in Chrome: independent results, manual review persists across remount and never sends", async () => {
  const bundle = {
    react: "react/cjs/react.production.js",
    "react/jsx-runtime": "react/cjs/react-jsx-runtime.production.js",
    scheduler: "scheduler/cjs/scheduler.production.js",
    "react-dom": "react-dom/cjs/react-dom.production.js",
    "react-dom/client": "react-dom/cjs/react-dom-client.production.js",
    "@/lib/inventoryStockMarketLabels": "src/lib/inventoryStockMarketLabels.ts",
    panel: "src/components/china-order-manager/InventoryStockMarketPanel.tsx",
  };
  let source = "const m={},require=k=>m[k];";
  for (const [key, file] of Object.entries(bundle)) {
    const code = file.startsWith("src/")
      ? compile(file)
      : readFileSync(path.resolve("node_modules", file), "utf8");
    source += "(function(exports){\n" + code + "\n})(m[" + JSON.stringify(key) + "]={});\n";
  }
  const mock = {
    id: "x",
    barcode: "BGG1-1",
    started_at: new Date().toISOString(),
    target: "SOLD_OUT",
    products: 2,
    checked: 2,
    submitted: 2,
    warnings: 0,
    revision: 1,
    step: { kind: "done" },
    rows: [
      {
        id: "1",
        key: "120020",
        mall: "셀링콕",
        code: "111",
        group: "manual",
        cause: "auth",
        offer: "품절",
        result: "실패",
      },
      {
        id: "2",
        key: "120021",
        mall: "옥션",
        code: "222",
        group: "verified",
        cause: "matched",
        offer: "품절",
        result: "성공",
      },
    ],
  };
  source +=
    "const item=" +
    JSON.stringify(mock) +
    ";" +
    `
    const login={...item,id:"y",barcode:"BAC3-2",issue:"샵플링 로그인 필요",rows:[{id:"33",mall:"도매의신",code:"4493860",offer:"판매중 노출",group:"auto",cause:"mismatch",listing:"selling",result:"미조회"}]};
    const actions=[];
    window.fetch=async(url,init)=>{
      if(url!=="/api/inventory-stock-control/market-check")throw Error("foreign endpoint");
      if(init.method==="POST"){const body=JSON.parse(init.body);actions.push(body.action);if(body.action==="recheck"&&body.id==="y"){login.revision++;login.issue="";return {ok:true,json:async()=>({ok:true,item:login})};}item.rows[0].mark={state:body.state,at:new Date().toISOString()};item.revision++;}
      return {ok:true,json:async()=>({ok:true,items:[item,login],item})};
    };
    const wait=()=>new Promise(r=>setTimeout(r,160));
    const rootNode=document.querySelector("main");
    const mount=async()=>{const root=require("react-dom/client").createRoot(rootNode);root.render(require("react").createElement(m.panel.InventoryStockMarketPanel));await wait();return root;};
    const root=await mount();
    const initial=rootNode.innerText.includes("마켓 인증 실패") && rootNode.innerText.includes("중복 전송 주의");
    const pick=label=>[...rootNode.querySelectorAll("button")].find(b=>b.textContent.includes(label)).click();
    const risk=rootNode.innerText.includes("판매글 상태 불일치 1건") && rootNode.innerText.includes("A21 미조회");
    pick("불일치만 보기");await wait();const only=rootNode.querySelector("tbody").innerText.includes("4493860")&&rootNode.querySelectorAll("tbody tr").length===1;
    pick("로그인 후 조회 재개");await wait();const resumed=!rootNode.innerText.includes("로그인 후 조회 재개");
    pick("반영 확인");await wait();const grid=rootNode.querySelector("tbody");
    const filtered=grid.innerText.includes("옥션")&&!grid.innerText.includes("셀링콕")&&!grid.innerText.includes("도매의신")&&grid.rows.length===1;
    pick("직접 조치");await wait();
    const sel=rootNode.querySelector("tbody select");sel.value="reviewed";sel.dispatchEvent(new Event("change",{bubbles:true}));await wait();
    root.unmount();const remount=await mount();
    const hidden=!rootNode.querySelector("tbody");
    rootNode.querySelector("input[type=checkbox]").click();await wait();
    const reviewed=rootNode.querySelector("tbody select").value;remount.unmount();
    output.textContent=JSON.stringify({actions,initial,filtered,hidden,reviewed,risk,only,resumed});
  `;
  const result = await chromeTest(source, "<main></main>");
  assert.deepEqual(result, {
    actions: ["recheck", "mark"],
    risk: true,
    only: true,
    resumed: true,
    initial: true,
    filtered: true,
    hidden: true,
    reviewed: "reviewed",
  });
});
