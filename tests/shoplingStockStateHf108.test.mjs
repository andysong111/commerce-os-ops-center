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
import { supportsStockMultiSearch } from "../src/lib/shoplingStockLaunchPlan.ts";

const require = createRequire(import.meta.url);
// Exercise the real chain of download routes, including every historical patch.
function loadSource(file) {
  const source = readFileSync(file + ".ts", "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = {};
  const dependency = id => {
    if (id.startsWith("@/")) return loadSource(path.resolve("src", id.slice(2)));
    if (id.startsWith(".")) return loadSource(path.resolve(path.dirname(file), id));
    return require(id);
  };
  new Function("exports", "require", code)(exports, dependency);
  return exports;
}

const cases = [
  ["BGG1-1", "119841,119842,119843,119844,119845,119846,120644,121111", [10,4,4,2,12,4,11,1]],
  ["BAG4-1", "119607,119608,119609,119625,119635,119640", [10,4,4,2,11,4]],
  ["BCH7-1", "118042,118043,118044,118084,118112,118126,122835,122837,122838,122839,122840,122841", [11,5,5,3,11,4,5,3,2,1,10,4]],
  ["BAC3-2", "120017,120018,120019,120020,120021,120022", [10,4,4,2,11,4]],
];

test("HF108 requires multi-key support before stock writes and queue launches", () => {
  for (const version of ["0.6.67", "0.6.64", "", undefined]) assert.equal(supportsStockMultiSearch(version), false);
  for (const version of ["0.6.68", "0.7.0", "1.0.0"]) assert.equal(supportsStockMultiSearch(version), true);
  for (const component of ["InventoryStockoutOperatorPanel", "StockSyncOperationalQueuePanel"]) {
    const src = readFileSync("src/components/china-order-manager/" + component + ".tsx", "utf8");
    assert.match(src, /&& supportsStockMultiSearch\(version\)/);
  }
});

test("HF108 Chrome: four A21 first-key failures, 32 goods / 182 rows, all injected scripts and closed failure paths", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "stock-a21-multi-"));
  try {
    const root = "src/app/api/shopling-stock-state-sync/download-hf";
    const route = loadSource(root + "108/route");
    const baseRoute = loadSource(root + "107/route");
    const request = new Request("http://localhost/download");
    const base = unzipSync(new Uint8Array(await (await baseRoute.GET(request)).arrayBuffer()));
    const latest = process.env.STOCK_HF108_ZIP ? readFileSync(process.env.STOCK_HF108_ZIP)
      : new Uint8Array(await (await route.GET(request)).arrayBuffer());
    const files = unzipSync(latest);
    assert.equal(JSON.parse(strFromU8(files["manifest.json"])).version, "0.6.68");
    assert.deepEqual(Object.keys(files).sort(), Object.keys(base).sort());
    const versions = ["014", "015", "019", "020"];
    const scripts = ["old", ...versions];
    for (const version of scripts) {
      const name = "content-a21-canonical-v" + (version === "old" ? "020" : version) + ".js";
      const source = strFromU8((version === "old" ? base : files)[name]);
      const marker = "chrome.runtime.onMessage.addListener(";
      assert.equal(source.split(marker).length, 2);
      // Only expose the two list phases in this temporary, offline fixture.
      await writeFile(path.join(dir, version + ".js"), source.replace(marker,
        'window.tests["' + version + '"] = [configureAndSearch, selectRowsAndOpenPopup, markWorker]; return; ' + marker));
    }
    const negatives = ["missing", "disabled", "duplicate", "wrongValue", "rejected", "resetBefore", "resetAfter", "foreign", "partial", "duplicateRow"];
    const html = `<!doctype html><meta charset="utf-8"><body><main></main><output></output>
<script>
window.tests={};
let calls=[], submits=0, clicks=0, guard="";
window.chrome.runtime={ sendMessage: async msg => {
  calls.push(msg);
  if (guard==="resetBefore" && msg.stage==="SEARCH_SUBMITTED") document.querySelector("[name=srch_match]").selectedIndex=0;
  return {ok:msg.type!=="A21_STALE_POPUP_PREFLIGHT_HF53",accepted:true,code:"TEST_BOUNDARY"};
}};
document.addEventListener("click", e=>{ if(e.target.closest("button")) clicks++; });
</script>
${scripts.map(v => '<script src="' + v + '.js"></script>').join("")}
<script>
(async()=>{
const results=[];
const mode='<select name="srch_match"><option value="exact">완전일치 검색</option><option value="or">OR 검색</option></select>';
const layout='<h1>쇼핑몰상품수정</h1><button>상품 수정전송</button><form><select><option>100</option><option>200</option></select><input type="checkbox" name="all_srch_no_term_btn"><select name="srch_tp"><option>다른 항목</option><option>샵플링상품코드</option></select><label>검색항목 다중검색 <input name="srch_txt" type="text"></label><select name="tsmt_sale_price_tp"><option value="J">최종전송 판매가</option><option value="E">쇼핑몰별 판매가</option></select><button>검색</button>';
async function run(version, [jobId,query,counts], scenario){
  calls=[]; submits=0; guard=scenario;
  document.querySelector("main").innerHTML=layout+({missing:"",single:"",disabled:mode.replace("<select","<select disabled"),duplicate:mode+mode,wrongValue:mode.replace('"or"','"contains"'),rejected:mode.replace("<select",'<select onchange="this.selectedIndex=0"')}[guard]??mode)+'</form><section></section>';
  const goodsKeys=query.split(",");
  const assignment={jobId,goodsKeys,runId:"r",mode:version==="015"?"STATUS_SELLING":"STATUS_SOLD_OUT",stockProductKindHf48:"SINGLE",stage:"START",stockSingleBatch:guard==="partial"};
  const [search,select,mark]=window.tests[version];
  let submitted="";
  HTMLFormElement.prototype.submit=function(){
    submits++;
    const data=new FormData(this);
    submitted=data.get("srch_txt");
    const keys=submitted.split(",");
    const matched=data.get("srch_match")==="or" && guard!=="partial" ? keys : keys.slice(0,1);
    let rows="";
    let id=0;
    for(const [i,key] of matched.entries())for(let j=0;j<counts[i];j++){
      id++;
      const display=(guard==="foreign" && id===1)?"999999":key;
      rows+='<tr><td><input type="checkbox" name="prod_join_chk[]" value="'+(guard==="duplicateRow"?1:id)+'"></td><td><a>'+display+'</a></td><td>몰</td><td>상품 '+key+'</td></tr>';
    }
    document.querySelector("section").innerHTML='총 조회수 : '+id+'건<table><tr><th>선택</th><th>샵플링 상품코드</th><th>쇼핑몰명</th><th>제목</th></tr>'+rows+'</table>';
  };
  await search(assignment);
  if(guard==="resetAfter") document.querySelector("[name=srch_match]").selectedIndex=0;
  const resultAssignment={...assignment,stage:"SEARCH_SUBMITTED"};
  // The v015 fallback also binds the marker to the exact worker stage.
  if(submits && version==="015") mark(resultAssignment);
  if(submits) await select(resultAssignment);
  results.push([version,jobId,scenario,submits,submitted,document.querySelectorAll('td input:checked').length,
     calls.find(x=>x.type==="A21_JOB_FAILURE")?.code || "",calls.some(x=>x.stage==="POPUP_OPENING")]);
}
const groups=${JSON.stringify(cases)};
for(const v of ${JSON.stringify(scripts)})for(const group of groups)await run(v,group,"main");
for(const negative of ${JSON.stringify(negatives)})await run("020",groups[0],negative);
await run("020",["one","119841",[10]],"single");
document.querySelector("output").textContent=JSON.stringify({results,clicks});
})().catch(e=>document.querySelector("output").textContent=JSON.stringify({error:String(e)}));
</script></body>`;
    const file = path.join(dir, "fixture.html");
    await writeFile(file, html);
    const chrome = process.env.CHROME_BIN || (process.platform === "win32" ? path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe") : "google-chrome");
    const proc = spawnSync(chrome, ["--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run",
      "--user-data-dir=" + path.join(dir, "profile"), "--dump-dom", pathToFileURL(file).href], { encoding: "utf8", timeout: 45000 });
    assert.ifError(proc.error);
    assert.equal(proc.status, 0, proc.stderr);
    const report = JSON.parse(proc.stdout.match(/<output>([^<]+)<\/output>/)?.[1] || "null");
    assert.ok(report?.results, JSON.stringify(report));
    assert.equal(report.clicks, 0);
    assert.equal(report.results.length, scripts.length * 4 + negatives.length + 1);
    for (const row of report.results) {
      const [v, id, scenario, submits, submitted, checked, code, opened] = row;
      const label = JSON.stringify(row);
      assert.equal(opened, false, label);
      const group = cases.find(c => c[0] === id);
      if (scenario === "main" || scenario === "single") {
        assert.equal(submits, 1, label);
        assert.equal(submitted, group?.[1] ?? "119841", label);
        assert.equal(checked, v === "old" ? 0 : group?.[2].reduce((a,b) => a+b) ?? 10, label);
        assert.equal(code, v === "old" ? "A21_GOODSKEY_RESULT_MISSING" : "TEST_BOUNDARY", label);
      } else {
        assert.equal(checked, 0, label);
        assert.equal(submits, ["resetAfter","foreign","duplicateRow","partial"].includes(scenario) ? 1 : 0, label);
        assert.equal(code, scenario === "partial" ? "A21_GOODSKEY_RESULT_MISSING"
          : ["foreign","duplicateRow"].includes(scenario) ? "A21_RESULT_SCOPE_INVALID_HF108" : "A21_OR_SEARCH_REQUIRED_HF108", label);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
});
