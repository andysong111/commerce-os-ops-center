import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { strFromU8, strToU8, zipSync, unzipSync } from "fflate";
const require = createRequire(import.meta.url);
const tools = createRequire(
  path.resolve(
    process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser",
    "package.json",
  ),
);
const browser = await tools("playwright").chromium.launch({
  headless: true,
  ...(process.env.RECEIPT_QA_CHROME
    ? { executablePath: process.env.RECEIPT_QA_CHROME }
    : {}),
});
try {
  const page = await browser.newPage();
  await page.route("**/*", r => r.request().url()==="https://fixture.invalid/" ? r.fulfill({contentType:"text/html",body:"<body></body>"}) : r.abort());
  await page.goto("https://fixture.invalid/");
  await page.addScriptTag({
    content: fs.readFileSync(
      path.resolve(path.dirname(require.resolve("fflate")), "../umd/index.js"),
      "utf8",
    ),
  });
  const code = ts.transpileModule(
    fs.readFileSync("src/lib/receiptDomeMappingWorkbook.ts", "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  await page.addScriptTag({
    content: "var exports={},require=()=>fflate;\n" + code,
  });
  const link = {
    id: "3377209",
    key: "121080",
    mall: "SMALL_00069",
    account: "andy8010",
    code: "64626599",
  };
  const target = { link, clone: "900001", sourceCode: "BCE5-1f" };
  const shared = [
    "연동코드",
    "샵플링상품코드",
    "쇼핑몰자사상품코드",
    "SMALL_00069",
    link.account,
    link.code,
    link.key,
    target.sourceCode,
  ];
  const cell = (col, row, v) =>
    '<c r="' + col + row + '" t="s"><v>' + v + "</v></c>";
  const source = process.env.DOME_A25_ORIGINAL
    ? fs.readFileSync(process.env.DOME_A25_ORIGINAL)
    : zipSync({
        "xl/sharedStrings.xml": strToU8(
          "<sst>" +
            shared.map((s) => "<si><t>" + s + "</t></si>").join("") +
            "</sst>",
        ),
        "xl/worksheets/sheet1.xml": strToU8(
          '<worksheet><sheetData><row r="1">' +
            cell("A", 1, 0) +
            cell("F", 1, 1) +
            cell("S", 1, 2) +
            '</row><row r="2"><c r="A2"><v>' +
            link.id +
            "</v></c>" +
            cell("B", 2, 3) +
            cell("C", 2, 4) +
            cell("E", 2, 5) +
            cell("F", 2, 6) +
            cell("R", 2, 7) +
            "</row></sheetData></worksheet>",
        ),
      });
  const processFile = (item) =>
    page.evaluate(
      ({ bytes, item }) =>
        Array.from(
          exports.replaceMappingKeys(new Uint8Array(bytes), [item], (s) =>
            new DOMParser().parseFromString(s, "application/xml"),
          ).bytes,
        ),
      { bytes: Array.from(source), item },
    );
  const before = unzipSync(source),
    after = unzipSync(new Uint8Array(await processFile(target)));
  assert.deepEqual(Object.keys(before), Object.keys(after));
  for (const file of Object.keys(before)) {
    if (file === "xl/worksheets/sheet1.xml") {
      const xml = strFromU8(after[file]),
        initial = strFromU8(before[file]);
      const field =
        /<c\b[^>]*\br="F2"[^>]*>(?:<v>\d+<\/v>|<is><t>\d+<\/t><\/is>)<\/c>/g;
      assert.equal(xml.replace(field, "F"), initial.replace(field, "F"));
      assert.match(
        xml,
        /<c\b[^>]*r="F2"[^>]*t="inlineStr"><is><t>900001<\/t><\/is>/,
      );
    } else assert.deepEqual(after[file], before[file]);
  }
  for (const invalid of [
    { ...target, clone: link.key },
    { ...target, link: { ...link, account: link.account + " " } },
    { ...target, link: { ...link, id: "1" } },
    { ...target, link: { ...link, code: "wrong" } },
  ])
    await assert.rejects(() => processFile(invalid));
  // Exercise the same controls the operator uses, with all marketplace traffic blocked.
  const build = await tools("esbuild").build({
    stdin: {
      contents:
        'import React from "react";import {createRoot} from "react-dom/client";import {ReceiptDomeSplitPanel} from "./src/components/china-order-manager/ReceiptDomeSplitPanel";createRoot(document.getElementById("app")).render(<ReceiptDomeSplitPanel draftId="qa" month="2026-11" disabled={false}><button>QA 실제 송신</button></ReceiptDomeSplitPanel>);',
      loader: "tsx",
      resolveDir: process.cwd(),
    },
    write: false,
    bundle: true,
    jsx: "automatic",
    platform: "browser",
    format: "iife",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const fixture = {
    ...target,
    cloneCode: "BCE5-1f_DOME_121080",
    reason: "",
    peerCount: 8,
  };
  await page.evaluate((item) => {
    window.qaState = "";
    window.qaWrites = 0;
    window.fetch = async (input, opts) => {
      if (
        !String(input).startsWith(
          "/api/china-order-manager/receipt-universe/dome-split?",
        )
      )
        throw Error("Unexpected endpoint");
      if (opts?.method === "POST") {
        window.qaState = "copy";
        window.qaWrites++;
      }
      return new Response(
        JSON.stringify({
          items: window.qaState ? [{ ...item, state: window.qaState }] : [],
        }),
        { headers: { "content-type": "application/json" } },
      );
    };
    document.body.innerHTML = '<div id="app"></div>';
  }, fixture);
  await page.addScriptTag({ content: build.outputFiles[0].text });
  await page
    .getByRole("button", { name: "도매꾹 옵션 상품 전용 코드 분리" })
    .click();
  await page.getByText("상품별 분리 상태와 수동 복구").click();
  assert.ok(
    (
      await page
        .getByRole("link", { name: "A4 원본 상품 복사창 열기" })
        .getAttribute("href")
    ).endsWith("prod_id=" + link.key),
  );
  assert.equal(
    await page.getByRole("button", { name: "QA 실제 송신" }).count(),
    0,
  );
  await page.evaluate(() => (window.qaState = "map"));
  await page
    .getByRole("button", { name: "도매꾹 전용 연결 다시 확인" })
    .click();
  await page.getByLabel("방금 저장한 A25 수정용 엑셀").waitFor();
  assert.equal(
    await page.getByRole("button", { name: "QA 실제 송신" }).count(),
    0,
  );
  await page.evaluate(()=>{
    const originalFetch=window.fetch;
    window.localSplitCommands=[];
    window.fetch=async(url,...rest)=>String(url)==="/api/shopling-card-queue" ? Response.json({state:"active"}) : originalFetch(url,...rest);
    window.addEventListener("message",e=>{
      const m=e.data;
      if(m?.direction!=="request" || m.channel!=="commerce-os-monthly-price-v1")return;
      window.localSplitCommands.push(m.command);
      let report={domeLocal:true};
      if(m.command==="DOME_SPLIT_LOCAL" && m.payload.expectedKey==="121080" && m.payload.linkId==="3377209"){
        window.qaState="ready";report={key:"121080",state:"ready",clone:"900001"};
      }
      window.postMessage({channel:m.channel,direction:"response",requestId:m.requestId,response:{ok:true,report}},location.origin);
    });
  });
  await page.getByRole("button",{name:"도매꾹 전용 코드 자동 복사·연결 (송신 없음)"}).click();
  await page.getByRole("button",{name:"QA 실제 송신"}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.localSplitCommands),["PING","DOME_SPLIT_LOCAL"]);
  await page
    .getByRole("button", { name: "도매꾹 전용 연결 다시 확인" })
    .click();
  await page.getByRole("button", { name: "QA 실제 송신" }).waitFor();
  assert.equal(await page.evaluate(() => window.qaWrites), 1);
  const controls = await tools("esbuild").build({
    stdin: {
      contents: 'import React from "react";import {createRoot} from "react-dom/client";import {ReceiptCorrectionExecutionPanel as Panel} from "./src/components/china-order-manager/ReceiptCorrectionExecutionPanel";createRoot(document.getElementById("qa-controls")).render(<Panel draftId="next" month="2027-01" activity={()=>{}} getProof={async()=>undefined} previewBusy={false}/>);',
      loader: "tsx", resolveDir: process.cwd(),
    },
    write:false, bundle:true, jsx:"automatic", platform:"browser", format:"iife",
    define:{"process.env.NODE_ENV":'"production"'},
  });
  const blank=await browser.newPage();
  const opsUrl="https://commerce-os-ops-center.vercel.app/china-order-manager";
  await blank.route("**/*",r=>r.request().url()===opsUrl?r.fulfill({contentType:"text/html",body:"<html><body></body></html>"}):r.abort());
  await blank.goto(opsUrl);
  await blank.evaluate(()=>{
    document.body.innerHTML='<div id="qa-controls"></div>';
    window.sent=0;
    const changes={id:"3359348",key:"117412",before:"BAB5-1(36)",after:"BAB5-1_36"};
    const outcome={id:changes.id,key:changes.key,account:"andy8010",market:"도매꾹",result:"확인 필요",
      beforeWrites:true,receipts:[],stages:[],reason:"도매꾹 공급사상품코드 허용 문자·길이 확인 필요 · 주문 연결용 자사상품코드 변경 전 보류"};
    const job={id:"parent",index:1,total:1,done:true,outcomes:[outcome],stageResults:[]};
    window.fetch=async(input,opts)=>{
      if(opts?.method==="POST") {window.sent++;throw Error("unexpected write");}
      const u=new URL(String(input),"https://test.invalid");
      const mode=u.searchParams.get("mode");
      if(u.searchParams.get("plan"))return Response.json({ids:[],held:[{key:"117412",reason:"원장 불일치"}]});
      return Response.json({job:mode==="supplierReadback"?null:mode==="supplier"?{...job,supplierReview:[changes]}:job});
    };
  });
  await blank.addScriptTag({content:controls.outputFiles[0].text});
  await blank.getByText("상품별 수정값과 결과 (1건)").click();
  await blank.getByRole("button",{name:"자사상품코드 자동 수정 (1건 · 송신 없음)"}).waitFor();
  const editLink=blank.getByRole("link",{name:"117412 상품수정 열기"});
  assert.ok((await editLink.getAttribute("href")).endsWith("prod_id=117412"));
  await blank.getByRole("button",{name:"수정값만 확인 (송신 없음)"}).click();
  await blank.getByText("원장 확인 필요 117412 (원장 불일치)").waitFor();
  await blank.getByRole("button",{name:"수정한 공급사코드 확인·미송신 건 이어가기"}).waitFor();
  assert.equal(await blank.evaluate(()=>window.sent),0);
  await blank.evaluate(()=>{
    const prior=window.fetch;
    window.localCommands=[];
    window.fetch=async(input,opts)=>String(input)==="/api/shopling-card-queue" ?
      Response.json({state:"active"}) : prior(input,opts);
    window.addEventListener("message",e=>{
      const m=e.data;
      if(m?.direction!=="request" || m.channel!=="commerce-os-monthly-price-v1")return;
      window.localCommands.push(m.command);
      const report=m.command==="PING"?{supplierEditor:true}:m.command==="SUPPLIER_EDIT" && m.payload.linkId==="3359348" && m.payload.expectedKey==="117412" ? {state:"confirmed",key:"117412"}:{};
      window.postMessage({channel:m.channel,direction:"response",requestId:m.requestId,response:{ok:true,report}},location.origin);
    });
  });
  await blank.getByRole("button",{name:"자사상품코드 자동 수정 (1건 · 송신 없음)"}).click();
  await blank.getByText("원장 확인 1/1건 · 확인 필요 0건").waitFor();
  assert.deepEqual(await blank.evaluate(()=>window.localCommands),["PING","SUPPLIER_EDIT"]);
  assert.equal(await blank.evaluate(()=>window.sent),0);
  console.log("Future-cycle held supplier recovery rendered; readback check caused zero writes.");
  console.log(
    "A25 passed: only F2 changed, all other sheet cells and package parts retained; four mismatched targets blocked.",
  );
} finally {
  await browser.close();
}
