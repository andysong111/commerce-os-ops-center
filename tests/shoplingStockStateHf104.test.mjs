import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { patchHf86CanonicalListSource } from "../src/lib/shoplingStockHf86Patch.ts";
import { patchStockPriceSource } from "../src/lib/shoplingStockHf104Patch.ts";

const base = unzipSync(await readFile("public/shopling-stock-state-sync/fixtures/commerce-os-shopling-stock-state-v0.6.48-hf85.zip"));
const legacy = patchHf86CanonicalListSource(strFromU8(base["content-a21-canonical-v019.js"]));
const fixed = patchStockPriceSource(legacy);
const goodsKeys = "120703,120704,120705,120706,120707,120708,122391,122393,122394,122395,122396,122398,122950,122951,122952,122953,122957,122961".split(",");
const dropdown = '<select name="tsmt_sale_price_tp"><option value="J">최종전송 판매가</option><option value="E">쇼핑몰별 판매가(미세팅시 최종전송판매가)</option></select>';
const radio = '<label><input type="radio" name="price" value="P" checked>최종전송판매가</label><label><input name="price" type="radio" value="J">쇼핑몰별판매가</label>';

test("BGD1-1 prepares all 18 goods on the redesigned A21 list and refuses an ambiguous price source before send", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "commerce-stock-selector-"));
  try {
    await writeFile(path.join(dir, "old.js"), legacy);
    await writeFile(path.join(dir, "fixed.js"), fixed);
    const cases = [
      ["incident", "old", dropdown, false],
      ["sold out", "fixed", dropdown, true],
      ["on sale", "fixed", dropdown, true],
      ["legacy", "fixed", radio, true],
      ["hidden duplicate", "fixed", dropdown + '<div hidden>' + radio + '</div>', true],
      ["absent", "fixed", "", false],
      ["wrong field", "fixed", dropdown.replace("tsmt_sale_price_tp", "unrelated"), false],
      ["wrong value", "fixed", dropdown.replace('value="E"', 'value="K"'), false],
      ["disabled", "fixed", dropdown.replace("<select ", "<select disabled "), false],
      ["duplicate", "fixed", dropdown + dropdown, false],
      ["conflicting widgets", "fixed", dropdown + radio, false],
      ["change rejected", "fixed", dropdown.replace("<select ", '<select onchange="this.selectedIndex=0" '), false],
    ];
    const layout = '<h1>쇼핑몰상품수정</h1><button>상품 수정전송</button><select><option>100</option><option>200</option></select><input type="checkbox" name="all_srch_no_term_btn"><select><option>샵플링상품코드</option></select><label>검색항목 다중검색 <input type="text" id="query"></label><div id="source"></div>';
    const html = `<!doctype html><meta charset="utf-8"><body><main></main><output></output>
<script>window.__COMMERCE_OS_EXPOSE_A21_V019_TEST_HOOKS__=true;</script>
<script src="old.js"></script><script>const oldHooks=window.__commerceOsA21V019TestHooks;</script>
<script src="fixed.js"></script><script>
const rows = []; let sends = 0;
document.addEventListener("click", event => { if(event.target.closest("button")) sends++; });
for (const [name, version, markup] of ${JSON.stringify(cases)}) {
  document.querySelector("main").innerHTML=${JSON.stringify(layout)};
  document.querySelector("#source").innerHTML=markup;
  const goodsKeys=${JSON.stringify(goodsKeys)};
  const hooks=version==="old" ? oldHooks : window.__commerceOsA21V019TestHooks;
  const result=hooks.prepareListAssignmentHf76({jobId:"BGD1-1", runId:"test", goodsKeys, mode:name==="on sale"?"STATUS_SELLING":"STATUS_SOLD_OUT", stockProductKindHf48:"SINGLE"});
  rows.push([name,result.ok,result.code||"",document.querySelector("#query").value,document.querySelector("#source select")?.value||document.querySelector("#source input:checked")?.value||""]);
}
document.querySelector("output").textContent=JSON.stringify({rows,sends});
</script></body>`;
    const page = path.join(dir, "a21.html");
    await writeFile(page, html);
    const chrome = process.env.CHROME_BIN || (process.platform === "win32" ? path.join(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe") : "google-chrome");
    const proc = spawnSync(chrome, ["--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run",
      "--user-data-dir=" + path.join(dir, "profile"), "--dump-dom", pathToFileURL(page).href], { encoding: "utf8", timeout: 45000 });
    assert.ifError(proc.error);
    assert.equal(proc.status, 0, proc.stderr);
    const report = JSON.parse(proc.stdout.match(/<output>([^<]+)<\/output>/)?.[1] || "null");
    assert.ok(report, "Chrome did not finish the A21 fixture");
    assert.equal(report.sends, 0);
    assert.equal(report.rows.length, cases.length);
    for (const [i, [name, ok, code, query, value]] of report.rows.entries()) {
      assert.equal(ok, cases[i][3], name);
      assert.equal(query, ok ? goodsKeys.join(",") : "", name);
      if (ok) assert.equal(value, name === "legacy" ? "J" : "E", name);
      else assert.equal(code, "A21_MALL_PRICE_SOURCE_NOT_FOUND_HF76", name);
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
});
