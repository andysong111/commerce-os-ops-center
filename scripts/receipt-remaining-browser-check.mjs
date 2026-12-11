import assert from "node:assert/strict";
import {createRequire} from "node:module";
import path from "node:path";
import {createServer} from "node:http";
const requireTools=createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS||"/tmp/monthly-price-browser","package.json"));
const {build}=requireTools("esbuild"),{chromium}=requireTools("playwright");
const script=await build({stdin:{contents:`import {createRoot} from "react-dom/client";
import {ReceiptRemainingPanel} from "./src/components/china-order-manager/ReceiptRemainingPanel";
createRoot(document.getElementById("root")).render(<ReceiptRemainingPanel draftId="draft" month="2026-11" refreshing={false} refreshAudit={async()=>{await fetch("/fixture/refresh");return true}}/>);`,resolveDir:process.cwd(),loader:"tsx"},bundle:true,write:false,jsx:"automatic",alias:{"@":path.resolve("src")}});
let refreshCount=0,writes=0,recorded=0,sellerReads=0,reportReads=0,browser;
const server=createServer(async (req,res)=>{
  const url=new URL(req.url,"http://localhost");
  if(url.pathname.endsWith("/exceptions")) {
    let body="";for await(const part of req)body+=part;
    const {action}=JSON.parse(body);
    if(!["start","advance","status"].includes(action)) writes++;
    const complete=action!=="start";
    return res.end(JSON.stringify({id:"receipt-exceptions:"+"a".repeat(64),day:"2026-12-06",done:complete?116:0,total:116,goods:complete?6110:0,complete,
      unlinked:complete?[{barcode:"BBA7-3",item:"test-item",name:"캔압축기",next:"상세페이지",status:"신규 출시 준비",leads:[]}]:[],
      withdrawn:complete?[{key:"120120",name:"회전 연필꽂이",group:"로켓배송",state:"Z"}]:[]}));
  }
  const isRecord=req.method==="POST" && url.pathname.endsWith("/remaining");
  if(isRecord) {
    let text="";for await(const part of req) text+=part;
    const action=JSON.parse(text).action;
    if(action==="sellerEvidence") sellerReads++; else {assert.equal(action,"recordLedger");recorded++;}
  }
  if(req.method!=="GET" && !isRecord) writes++;
  if(url.pathname==="/app.js"){res.setHeader("content-type","text/javascript");return res.end(script.outputFiles[0].text);}
  if(url.pathname==="/"){res.setHeader("content-type","text/html;charset=utf-8");return res.end('<div id="root"></div><script src="/app.js"></script>');}
  res.setHeader("content-type","application/json");
  if(url.pathname==="/fixture/refresh"){refreshCount++;return res.end("{}");}
  if(url.pathname.endsWith("/execute"))return res.end('{"job":null}');
  if(!refreshCount){res.statusCode=428;return res.end('{"refresh":true}');}
  if(!isRecord) reportReads++;
  const pending=isRecord || url.searchParams.get("filter")==="남은 항목";
  const ledger=isRecord || url.searchParams.get("range")==="ledger";
  const full=ledger||url.searchParams.get("range")==="cycle";
  const report={active:false,ids:[],draftId:"draft",month:"2026-11",auditId:(full?"c":"a").repeat(64),
    sellerSummary:{accepted:1,pending:7,withPrice:3,withoutPack:2,withoutPrice:4,historicalOnly:2,ready:0},ledger:ledger?{matched:34,recorded:recorded>0,complete:false}:undefined,goods:full?323:262,links:1610,accounts:[{market:"TEMU",account:"owner",links:1,ready:0,matched:0}],missing:[],siblingLinks:1,unlinkedBarcodes:full?["BBA7-3"]:[],
    checkedAt:"2026-12-06T00:00:00Z",totals:{"제외":1,"남은 항목":0},total:pending?0:1,rows:pending?[]:[{id:"3375795",key:"120601",code:"604644117948779",
    market:"TEMU",account:"owner",name:"사이드미러 스퀴즈",kind:"제외",parent:"제외",options:"제외",price:"제외",target:null,base:null,reason:"운영 제외 마켓 · TEMU"}]};
  return res.end(JSON.stringify(isRecord?{report}:report));
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
try {
  browser=await chromium.launch({headless:true,...(process.env.RECEIPT_QA_CHROME?{executablePath:process.env.RECEIPT_QA_CHROME}:{})});
  const page=await browser.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.goto("http://127.0.0.1:"+server.address().port);
  await page.getByRole("button",{name:"남은 건 대조 · 송신 없음"}).click();
  await page.getByText("323개 상품 ·",{exact:false}).waitFor();
  assert.equal(await page.getByText("사이드미러 스퀴즈 · 120601",{exact:false}).count(),0,"기존 제외 건은 처음 열린 잔여 목록에서 숨겨야 한다");
  await page.getByRole("button",{name:"잔여 상품만 보기"}).click();
  await page.getByText("사이드미러 스퀴즈 · 120601", {exact:false}).waitFor();
  assert.equal(await page.getByRole("button",{name:"확정된 잔여 계정만 실제 송신"}).isDisabled(),true);
  await page.getByRole("button",{name:"제외 1",exact:true}).click();
  await page.getByText("운영 제외 마켓 · TEMU",{exact:false}).waitFor();
  await page.getByRole("button",{name:"차시 전체 계정 보기"}).click();
  await page.getByText("323개 상품 ·",{exact:false}).waitFor();
  await page.getByText("입고 B코드 중 마켓 연동을 확인할 수 없는 품목 1개").click();
  await page.getByText("BBA7-3",{exact:true}).waitFor();
  await page.getByRole("button",{name:"미연결 B코드·운영 제외 상품 대조 (송신 없음)"}).click();
  await page.getByRole("link",{name:"출시 상품 열기"}).waitFor();
  assert.match(await page.getByRole("link",{name:"출시 상품 열기"}).getAttribute("href"),/detailPageItem=test-item/);
  await page.reload();await page.getByText("323개 상품 ·",{exact:false}).waitFor();
  await page.getByText("신규 출시 준비",{exact:false}).waitFor();
  await page.getByText("원장 삭제 상태 1개",{exact:false}).click();
  await page.getByText("회전 연필꽂이",{exact:false}).waitFor();
  assert.equal(await page.getByRole("button",{name:"운영 제외 상품의 마켓 연결 확인"}).count(),0);
  await page.getByRole("button",{name:/남은 항목 보기/}).click();
  await page.waitForFunction(()=>document.querySelector('button[aria-pressed="true"]')?.textContent?.includes("남은 항목"));
  assert.equal(await page.getByText("사이드미러 스퀴즈 · 120601",{exact:false}).count(),0);
  const beforeRecord=reportReads;
  await page.getByRole("button",{name:"대기 원장 전체 대조·완료 기록 연결"}).click();
  await page.getByText("실제 반영 확인 34건 · 6단계 기록 연결 완료 · 자금 마감 대기").waitFor();
  assert.equal(reportReads,beforeRecord,"원장 연결 응답을 받으면 같은 대조를 다시 요청하지 않는다");
  await page.reload();await page.getByText("6단계 기록 연결 완료",{exact:false}).waitFor();
  assert.equal(refreshCount,1,"기존 차시 예외 보기와 새로고침이 전체 마켓 조회를 다시 시작했다");assert.equal(recorded,1);assert.equal(await page.getByRole("button",{name:"확정된 잔여 계정만 실제 송신"}).isDisabled(),true);
  await page.getByRole("button",{name:"남은 판매자 자료·옵션 구매가 대조 (송신 없음)"}).click();
  await page.waitForFunction(()=>!document.querySelector('button[disabled]')?.textContent?.includes("잔여 계정 대조 중"));
  await page.getByText("이번 차시 정상 처리 1건",{exact:false}).waitFor();
  assert.equal(sellerReads,1);assert.equal(refreshCount,1);
  assert.equal(writes,0);assert.deepEqual(errors,[]);console.log("잔여·전체 조회, 구 대조 갱신, 정책 미확정 송신 차단, 새로고침 복구 확인");
} finally {await browser?.close();server.close();}
