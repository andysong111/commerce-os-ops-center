import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const tools = createRequire(path.resolve(process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser", "package.json"));
const { build } = tools("esbuild");
const { chromium } = tools("playwright");
const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
    import { createRoot } from "react-dom/client";
    import Editor from "./src/app/product-launch-editor/ProductLaunchStandaloneEditor";
    createRoot(document.getElementById("root")).render(<Editor itemId="fixture" />);
  ` },
  bundle: true, write: false, jsx: "automatic", platform: "browser",
  define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
try {
  const page = await browser.newPage();
  page.on("pageerror", error => { throw error; });
  const code = "BGG1-1", second = "BBB2-2";
  const item = { id: "fixture", productName: "계란펀칭기", modelNumber: "AAA316",
    orderOptions: [code, second].map(barcode => ({ barcode, saleOption: "단품", unitCostKrw: 291 })) };
  const rows = new Map([[code, { barcode: code, product_name: item.productName, unit_cost_krw: 360, revision: "initial" }]]);
  let writes = 0, failRead = false;
  const unexpected = [];
  await page.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname === "/detail") return route.fulfill({contentType: "text/html; charset=utf-8", body: '<div id="root"></div><script src="/app.js"></script>'});
    if (url.pathname === "/app.js") return route.fulfill({contentType: "text/javascript; charset=utf-8", body: bundle.outputFiles[0].text});
    if (url.pathname === "/api/product-launch-tracker/normalized-optimized" && req.method() === "GET" && url.searchParams.get("id") === item.id)
      return route.fulfill({ json: { ok: true, item } });
    if (url.pathname === "/api/china-order-manager/fixed-selling-costs" && url.searchParams.get("itemId") === item.id) {
      if (req.method() === "GET") return route.fulfill(failRead ? { status: 503, json: {ok: false} }
        : { json: { ok: true, codes: [code, second], rows: [...rows.values()] } });
      const data = req.postDataJSON();
      assert.ok([code, second].includes(data.barcode));
      if (data.revision !== rows.get(data.barcode)?.revision)
        return route.fulfill({ status: 409, json: {ok: false, message: "다른 창에서 설정을 변경했습니다."} });
      writes++;
      if (data.action === "remove") rows.delete(data.barcode);
      else rows.set(data.barcode, {barcode: data.barcode, unit_cost_krw: data.unitCostKrw, revision: String(writes)});
      return route.fulfill({json: {ok: true, row: rows.get(data.barcode) ?? null}});
    }
    unexpected.push(req.method() + " " + url.pathname);
    return route.abort();
  });
  await page.goto("http://fixture.invalid/detail");
  const open = () => page.getByText("B코드별 판매원가 고정", {exact: true}).click();
  const panel = page.locator("details").filter({hasText: "B코드별 판매원가 고정"});
  const amount = panel.getByLabel("개당 판매원가 (원)");
  const select = panel.getByRole("combobox", {name: "상품 B코드"});
  const click = name => panel.getByRole("button", {name, exact: true}).click();
  const message = text => panel.getByRole("status").filter({hasText: text}).waitFor();
  await open();
  await select.selectOption(code);
  assert.equal(await amount.inputValue(), "360");
  await select.selectOption(second);
  assert.equal(await amount.inputValue(), "");
  await amount.fill("0");
  await click("고정 추가");
  assert.equal(writes, 0);
  await amount.fill("420");
  await click("고정 추가");
  await message("420원으로 저장");
  assert.equal(rows.get(code).unit_cost_krw, 360);
  await select.selectOption(code);
  rows.get(code).revision = "other-window";
  await amount.fill("361");
  await click("수정 저장");
  await message("다른 창");
  assert.equal(writes, 1);
  await click("목록 새로고침");
  await amount.fill("365");
  await click("수정 저장");
  await message("365원으로 저장");
  await page.reload();
  await open();
  await select.selectOption(code);
  assert.equal(await amount.inputValue(), "365");
  await click("고정 해제");
  assert.equal(writes, 2);
  await click("고정 해제 확인");
  await message("고정을 해제");
  assert.equal(rows.has(code), false);
  assert.equal(rows.get(second).unit_cost_krw, 420);
  failRead = true;
  await click("목록 새로고침");
  await message("불러오지 못했습니다");
  assert.ok(await amount.isDisabled());
  assert.deepEqual(unexpected, []);
  console.log("PASS launch detail fixed selling cost: read, create, stale revision, update, reload, confirmed removal, failed read");
} finally {
  await browser.close();
}
