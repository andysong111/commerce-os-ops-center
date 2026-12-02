import { cardQueueFixture, serveCardQueue } from "./fixtures/shopling-card-queue.mjs";
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { loadModule } from '../tests/monthly-price-module.mjs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import path from 'node:path';
const tools = createRequire(path.join(process.env.MONTHLY_PRICE_BROWSER_TOOLS || '/tmp/monthly-price-browser', 'package.json'));
const {build} = tools('esbuild'), {chromium} = tools('playwright');
const root = process.cwd(), draftId = 'fast-purchase-draft:0123456789abcdef0123';
const bundle = await build({stdin:{contents:`
import React from 'react';import {createRoot} from 'react-dom/client';
import {StockSyncHF15Bridge} from './src/components/china-order-manager/StockSyncHF15Bridge';
import {ReceiptOnSalePanel} from './src/components/china-order-manager/ReceiptOnSalePanel';
function Workspace() {
  const [rows, setRows] = React.useState(null);
  return <><StockSyncHF15Bridge/><ReceiptOnSalePanel draftId="${draftId}" rows={rows} setRows={setRows}/></>;
}
createRoot(document.querySelector('main')).render(<Workspace/>);
`,resolveDir:root,loader:'tsx'},bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',alias:{'@':path.join(root,'src')}});
const core = loadModule('../src/lib/receiptOnSaleCore.ts', {
  './internalChinaReceiptFollowupCore': loadModule('../src/lib/internalChinaReceiptFollowupCore.ts', {})
});
const partial = JSON.parse(readFileSync(new URL('../tests/fixtures/receipt-onsale-bcd8-1-popup.json', import.meta.url)));
const updateQueue = cardQueueFixture();
const server = createServer(async (req,res) => {
  if (req.url === "/api/shopling-card-queue") return serveCardQueue(req,res,updateQueue);
  if (req.url === '/ui.js') { res.setHeader('content-type','application/javascript');res.end(bundle.outputFiles[0].text); }
  else { res.setHeader('content-type','text/html; charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><main></main><script src="/ui.js"></script>'); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({headless:true,...(process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE ? {executablePath:process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE} : {})});
  const page = await browser.newPage();
  const rows = ['BBB2-2','BBA2-1','BBA3-1'].map((barcode,i) => ({barcode,quantity:5,jobId:'receipt-onsale:test:'+barcode,
    state:i===2?'HELD':'PENDING',canStart:i!==2,canRecheck:i===2,message:i===2?'샵플링 상품 연결 확인 필요':'판매중 덮어쓰기 전송 대기'}));
  const claims=[],finished=[],errors=[];
  let lostResponseKey;
  page.on('pageerror',err=>{errors.push(String(err));console.error(err);});
  await page.route('**/api/china-order-manager/receipt-on-sale*', async route => {
    const req=route.request(),data=req.method()==='POST'?req.postDataJSON():null;
    assert.equal(data ? data.draftId : new URL(req.url()).searchParams.get('draftId'),draftId);
    let body={ok:true,rows};
    if(data?.action==='review'){
      const r=rows.find(r=>r.jobId===data.jobId);assert.equal(r.canRecheck,true);
      r.canRecheck=false;r.canStart=true;r.state='PENDING';body={ok:true,job:null,message:'상품 연결 확인 완료'};
    }
    if(data?.action==='claim'){
      const r=rows.find(r=>r.jobId===data.jobId);
      if (r.state === 'STARTED') {
        assert.equal(r.barcode,'BBB2-2');
        assert.equal(data.attemptId,lostResponseKey);
      } else {
        assert.equal(r.state,'PENDING');r.state='STARTED';r.canStart=false;claims.push(r.barcode);
        if (r.barcode === 'BBB2-2') {
          assert.match(data.attemptId,/^[0-9a-f-]{36}$/);
          lostResponseKey = data.attemptId;
          return route.fulfill({status:504,contentType:'text/plain',body:'An error occurred with your deployment'});
        }
      }
      body={ok:true,job:{jobId:r.jobId,barcode:r.barcode,desiredStatus:'ON_SALE',stockBatchPlan:'signed'}};
    }
    if(data?.action==='finish'){
      const r=rows.find(r=>r.jobId===data.jobId);assert.equal(r.state,'STARTED');finished.push(r.barcode);
      r.state='ACCEPTED';r.message='Shopling 전송 접수 확인';body={ok:true,outcome:'SUCCEEDED'};
    }
    await route.fulfill({json:body});
  });
  await page.addInitScript(() => {
    const base='COMMERCE_OS_SHOPLING_STOCK_SYNC_';
    window.posted=[];
    let lostReceipt;
    window.addEventListener('message',event=>{
      const d=event.data;
      const post=msg=>window.postMessage({...msg,extensionVersion:window.stockVersion || '0.6.63'},location.origin);
      if(d?.type===base+'EXTENSION_PING_HF27'){
        post({type:base+'EXTENSION_READY_HF27'});
        post({type:base+'STATUS_HF27',statusProbeOk:true,idleConfirmed:true,active:null});
      }
      if(d?.type===base+'SESSION_PREFLIGHT_REQUEST')post({type:base+'SESSION_PREFLIGHT_RESULT',requestId:d.requestId,ok:true,authenticated:true});
      if(d?.type===base+'START_HF27'){
        window.posted.push(d.job.barcode);
        const result={type:base+'RESULT_HF27',jobId:d.job.jobId,job:d.job,finishedAt:Date.now(),outcome:'SUCCEEDED',evidence:{stockPlanComplete:true}};
        if (d.job.barcode==='BBB2-2') lostReceipt=result;
        else post(result);
      }
      if(d?.type==='COMMERCE_OS_READ_INBOUND_RECEIPT' && lostReceipt && d.jobId===lostReceipt.jobId &&
        d.barcode===lostReceipt.job.barcode && d.draftId==='fast-purchase-draft:0123456789abcdef0123'){
        window.recoveredReceipt=true;
        post(lostReceipt);
        lostReceipt=null;
      }
    });
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.getByText('B코드별 결과와 보류 사유').click();
  await page.getByText('샵플링 상품 연결 확인 필요',{exact:false}).waitFor();
  await page.getByRole('button',{name:'판매중 전송 이어가기'}).click();
  await page.getByText(/v0\.6\.65 이상으로 업데이트/).waitFor();
  assert.deepEqual(claims,[]);
  assert.deepEqual(await page.evaluate(()=>window.posted),[]);
  await page.evaluate(()=>{window.stockVersion='0.6.65';});
  await page.getByRole('button',{name:'판매중 전송 이어가기'}).click();
  await page.getByText('접수 완료 2건 · 보류 1건',{exact:false}).first().waitFor();
  assert.deepEqual(claims,['BBB2-2','BBA2-1']);assert.deepEqual(finished,claims);
  assert.deepEqual(await page.evaluate(()=>window.posted),claims);
  assert.equal(await page.evaluate(()=>window.recoveredReceipt),true);
  await page.reload();await page.getByText('접수 완료 2건 · 보류 1건',{exact:false}).first().waitFor();
  assert.equal(await page.getByRole('button',{name:'판매중 전송 이어가기'}).isDisabled(),true);
  await page.getByRole('button',{name:/보류 상품 연결 재확인/}).click();
  await page.getByText('접수 완료 2건 · 보류 0건',{exact:false}).first().waitFor();
  assert.deepEqual(claims,['BBB2-2','BBA2-1']);
  assert.deepEqual(await page.evaluate(()=>window.posted),[]);assert.deepEqual(errors,[]);
  console.log('PASS · old extension blocked, BBB2-2 lost HTTP 504 claim recovered with exactly one extension START, serial dispatch and reload without resend · zero production writes');
  for (const scenario of ['continue', 'archived', 'missing-popup', 'uncertain', 'login-lost', 'worker-unavailable']) {
    await verifyAfterFailure(browser, scenario);
  }
} finally { await browser?.close();server.close(); }

async function verifyAfterFailure(browser, scenario) {
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  const codes = scenario === 'missing-popup' ? [partial.start.barcode, 'BCD8-2', 'BCE1-1'] : ['BBA4-1', 'BBA4-2', 'BBA4-3'];
  const rows = codes.map(barcode => ({ barcode, quantity: 30, jobId: 'receipt-onsale:test:' + barcode,
    state: 'PENDING', canStart: true, message: '판매중 전송 대기' }));
  if (scenario === 'missing-popup') rows[0].jobId = partial.start.jobId;
  const parked = ['archived', 'missing-popup'].includes(scenario);
  const claims = [], finishes = [];
  const scenarioQueue = cardQueueFixture();
  await page.route("**/api/shopling-card-queue", route => route.fulfill({json:scenarioQueue(route.request().postDataJSON())}));
  await page.route("**/api/shopling-card-queue?inspect=receipt", route => route.fulfill({json:{popup: scenario === "archived" ? {
    jobId: rows[0].jobId, barcode: codes[0], tabId: 301, frameId: 0, invokedAt: Date.now(),
  } : scenario === 'missing-popup' ? {
    ...core.archivedReceiptPopup(partial.start, partial.terminal), jobId: rows[0].jobId, barcode: codes[0], invokedAt: Date.now(),
  } : null}}));
  await page.route('**/api/china-order-manager/receipt-on-sale*', async route => {
    const request = route.request();
    const input = request.method() === 'POST' ? request.postDataJSON() : {};
    const row = rows.find(r => r.jobId === input.jobId);
    let body = { ok: true, rows };
    if (input.action === 'claim') {
      assert.equal(row.state, 'PENDING');
      assert.ok(rows.every(r => r.state !== 'STARTED'));
      claims.push(row.barcode);
      row.canStart = false;
      if ((scenario === 'continue' || parked) && row.barcode === codes[1]) {
        row.state = 'HELD';
        body = { ok: true, job: null, message: '같은 샵플링 상품의 이전 전송 접수 확인 필요' };
      } else {
        row.state = 'STARTED';
        body = { ok: true, job: { ...row, stockBatchPlan: 'signed', desiredStatus: 'ON_SALE' } };
      }
    } else if (input.action === 'finish') {
      assert.equal(row.state, 'STARTED');
      finishes.push(row.barcode);
      row.state = input.outcome === 'SUCCEEDED' ? 'ACCEPTED' : 'HELD';
      body = { ok: true, outcome: input.outcome, workerArchived: parked && row.barcode === codes[0], message: input.message };
    }
    await route.fulfill({ json: body });
  });
  await page.addInitScript(({ scenario, first }) => {
    const prefix = 'COMMERCE_OS_SHOPLING_STOCK_SYNC_';
    let sessions = 0;
    window.sent = [];
    window.addEventListener('message', ({ data }) => {
      if (data.type === "COMMERCE_OS_INSPECT_ARCHIVED_STOCK_POPUP") {
        window.probed = data.popupTabId;
        window.postMessage({ ...data, type: "COMMERCE_OS_ARCHIVED_STOCK_POPUP_STATUS", ended: true }, location.origin);
      }
      const reply = (type, fields = {}) => window.postMessage({ type: prefix + type, extensionVersion: '0.6.65', ...fields }, location.origin);
      if (data.type === prefix + 'EXTENSION_PING_HF27') {
        reply('EXTENSION_READY_HF27'); reply('STATUS_HF27', { statusProbeOk: true, idleConfirmed: true, active: null });
      }
      if (data.type === prefix + 'SESSION_PREFLIGHT_REQUEST') {
        const ready = ++sessions === 1 || scenario !== 'login-lost';
        reply('SESSION_PREFLIGHT_RESULT', { ok: ready, authenticated: ready, requestId: data.requestId, message: '로그인 확인 필요' });
      }
      if (data.type === prefix + 'START_HF27') {
        const job = data.job;
        window.sent.push(job.barcode);
        const finish = (outcome, message) => reply('RESULT_HF27', { jobId: job.jobId, job, outcome, message, finishedAt: Date.now() });
        if (scenario === 'uncertain' || (['archived','missing-popup'].includes(scenario) && job.barcode === first)) finish('UNCERTAIN', '원래 송신 결과 확인 필요');
        else if (job.barcode === first || scenario === 'worker-unavailable') finish('FAILED', 'HF76_FRESH_A21_WORKER_NOT_READY');
        else window.finishIndependent = () => finish('SUCCEEDED', 'Shopling 전송 접수 확인');
      }
    });
  }, { scenario, first: codes[0] });
  try {
    await page.goto('http://127.0.0.1:' + server.address().port);
    const run = page.getByRole('button', { name: '판매중 전송 이어가기' });
    await run.click();
    if (scenario === 'continue' || parked) {
      await page.getByText('접수 완료 0건 · 보류 2건 · 결과 대기 1건 · 전송 대기 0건').waitFor();
      assert.equal(await run.isDisabled(), true);
      await page.waitForFunction(() => typeof window.finishIndependent === 'function');
      await page.evaluate(() => window.finishIndependent());
      await page.getByText('접수 완료 1건 · 보류 2건 · 결과 대기 0건 · 전송 대기 0건').waitFor();
      assert.deepEqual(claims, codes);
      assert.deepEqual(finishes, [codes[0], codes[2]]);
    } else {
      const stop = { uncertain: '이후 전송을 멈췄습니다', 'login-lost': '로그인 확인 필요', 'worker-unavailable': '남은 상품은 대기로 두었습니다' };
      await page.getByText(stop[scenario], {exact: false}).waitFor();
      assert.deepEqual(claims, scenario === 'worker-unavailable' ? codes.slice(0, 2) : codes.slice(0, 1));
      assert.deepEqual(finishes, claims);
    }
    if (scenario === 'missing-popup') assert.equal(await page.evaluate(() => window.probed), partial.terminal.evidence.completedStockPlanLegs[0].acceptedPopupTabId);
    assert.deepEqual(await page.evaluate(() => window.sent), finishes);
    console.log('PASS · ' + codes[0] + ' receipt queue · ' + scenario);
  } finally { await page.close(); }
}
