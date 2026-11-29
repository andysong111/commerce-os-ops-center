import assert from "node:assert/strict";
import path from "node:path";
import { readDashboardAccount } from "../local-agent/src/shopling-dashboard-session.mjs";
import { createRequire } from "node:module";
import {
  storefrontProbe,
  smsForm,
} from "../local-agent/mobile-work-center/restock-browser.mjs";
import {
  searchSmsHistory,
  historyRows,
} from "../local-agent/mobile-work-center/restock-sms.mjs";
const requireTools = createRequire(
  path.join(
    process.env.MONTHLY_PRICE_BROWSER_TOOLS || "/tmp/monthly-price-browser",
    "package.json",
  ),
);
const { chromium } = requireTools("playwright"),
  { build } = requireTools("esbuild");
const bundle = await build({
  stdin: {
    contents:
      `import React from "react";
       import {createRoot} from "react-dom/client";
       import {RestockAlerts} from "./src/app/restock-alerts/RestockAlerts";
       import Captcha from "./src/app/shopling-captcha/[token]/ShoplingCaptchaClient";
       createRoot(document.querySelector("main")).render(location.pathname === "/captcha-fixture"
         ? <Captcha token="fixture"/> : <RestockAlerts draft=""/>);`,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  platform: "browser",
  define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
  alias: { "@": path.join(process.cwd(), "src") },
});
const browser = await chromium.launch({
  headless: true,
  ...(process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE
    ? { executablePath: process.env.MONTHLY_PRICE_BROWSER_EXECUTABLE }
    : {}),
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  serviceWorkers: "block",
});
const templateStore = new Map();
let posted,
  mode = "off",
  selectedTest = null,
  requestedTest = null,
  submits = 0;
let latestServerPreview = "";
let acceptedPreviews = 0;
let phoneStatus = "ANSWER_SUBMITTED";
try {
  await context.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === "127.0.0.1") {
      if (u.pathname === "/api/shopling-captcha/fixture") {
        assert.equal(route.request().method(), "GET");
        return route.fulfill({ json: { ok: true, challenge: {
          status: phoneStatus, imageVersion: 2, expired: false, imageAvailable: false,
          confirmationDelayed: phoneStatus === "ANSWER_SUBMITTED",
        } } });
      }
      if (u.pathname === "/app.js")
        return route.fulfill({
          contentType: "application/javascript",
          body: bundle.outputFiles[0].text,
        });
      if (u.pathname === "/api/restock-alerts") {
        if (u.searchParams.has("domeggookItem")) {
          const item = u.searchParams.get("domeggookItem");
          return item === "12345" ? route.fulfill({json:{matched:true}})
            : route.fulfill({status:409,json:{error:"선택한 B코드에 연결된 도매꾹 상품번호 중 " + item + "번이 없습니다."}});
        }
        if (u.searchParams.has("templates")) return route.fulfill({json:{templates:[...templateStore.values()]}});
        if (u.searchParams.has("models")) {
          const query = u.searchParams.get("models");
          const option = {barcode:"BCE6-1", skuId:"fixture-option", modelNo:"AAA415", productName:"붙이는줄자", optionName:"1미터 역방향"};
          const models = ["줄자", "AAA41", "AAA415"].includes(query)
            ? [option, {...option, barcode:"BCE6-2", skuId:"fixture-second", optionName:"2미터"}]
            : /^BCE6(?:-1)?$/.test(query) ? [option] : [];
          return route.fulfill({json:{models}});
        }
        if (u.searchParams.get("lookup") === "BAB2-2") return route.fulfill({json:{product:null}});
        if (u.searchParams.has("lookup")) return route.fulfill({json:{product:{
          name:"기존 상품명",url:"https://dosomesaurus.com/product/detail.html?product_no=705"}}});

        if (route.request().method() === "POST") {
          posted = route.request().postDataJSON();
          if (posted.action === "send-preview") {
            if (latestServerPreview && posted.expectedBody !== latestServerPreview.replace("\n", " [시험]\n"))
              return route.fulfill({ status: 409, json: { error: "문자가 변경되었습니다.", preview: latestServerPreview } });
            acceptedPreviews++;
          }
          if (posted.action === "save-template") {
            assert.equal(posted.version,templateStore.get(posted.name)?.version ?? null);
            const template={name:posted.name, body:posted.body, version:crypto.randomUUID()};
            templateStore.set(template.name,template);
            return route.fulfill({json:{template}});
          }
          if (posted.action === "quote") return route.fulfill({json:{state:"ready",result:{complete:true,marketCount:4,offer:{market:"스마트스토어",price:4100,url:"https://smartstore.naver.com/example/products/13"}}}});
          if (posted.action === "settings") mode = posted.mode;
          if (posted.action === "send-test") requestedTest = posted.id;
          if (posted.action === "activate-after-test") selectedTest = posted.id;
          return route.fulfill({ json: { ok: true } });
        }
        return route.fulfill({
          json: {
            items: requestedTest
              ? [
                  {
                    id: requestedTest,
                    operatorTest: true,
                    barcode: "운영자 시험 문자",
                    phone: "010-****-5555",
                    status: "READY",
                    created: "2026-11-28T01:00:00Z",
                  },
                ]
              : [],
            asOf: "2026-11-29T04:00:00Z",
            total: requestedTest ? 1 : 0,
            settings: {
              mode,
              sender: "01000000000",
              opt_out: "0800000000",
              activate_after_test: selectedTest,
            },
          },
        });
      }
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<main></main><script src="/app.js"></script>',
      });
    }
    if (u.hostname === "dosomesaurus.com")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<h1>컨트롤러</h1><select id="product_option_id1" onchange="document.querySelector(\'tr span\').textContent=\'- \'+this.value;document.querySelector(\'tr\').hidden=false"><option value="*">옵션 선택</option><option value="ps4" disabled>ps4 [품절]</option><option value="ps5">ps5</option></select><div class="action_button"><a class="btnSubmit">BUY IT NOW</a></div><table><tr class="option_product" hidden><td class="product"><span></span><input type="hidden" class="option_box_id" value="P0001"><input class="quantity_opt" value="1"></td></tr></table>',
      });
    if (
      u.hostname === "kt.shopling.co.kr" &&
      u.pathname === "/cmpy/sms_list.phtml"
    )
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<select><option>2026</option></select><select><option>01</option><option selected>11</option><option>12</option></select><select name="srch_tp"><option>검색항목</option><option value="rnum">수신번호</option></select><input name="srch_txt"><input type="button" value="검색"><table><tr><th>NO.</th><th>발송일자</th><th>발신번호</th><th>수신번호</th><th>SMS내용</th><th>구분</th><th>전송상태</th><th>발송자ID</th></tr><tr id="initial"><td>검색 버튼을 누르세요</td></tr></table>',
      });
    if (u.hostname === "kt.shopling.co.kr")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: '<textarea id="sms_smsg1" onkeyup="document.querySelector(\'#current_byte\').textContent=this.value.length*2"></textarea><strong id="current_byte">0</strong><input id="send_num_list"><div><span>204건</span><div>발신번호 <select name="sms_send_num"><option>01000000000</option></select></div></div><input type="text" name="rcv_num[]"><input type="text" name="rcv_num[]"><input type="button" value="보내기" onclick="recordFixtureClick()">',
      });
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto("http://127.0.0.1:4111/");
  const draftField=page.getByLabel("알림메시지 초안");
  await draftField.fill("재입고 안내 {상품}");
  await page.getByText("현재 초안을 템플릿으로 저장").click();
  await page.getByLabel("템플릿 이름").fill("도매 안내");
  await page.getByRole("button",{name:"템플릿 저장",exact:true}).click();
  await page.getByText("‘도매 안내’ 템플릿을 저장했습니다.",{exact:false}).waitFor();
  assert.equal(posted.action,"save-template");
  await page.reload();
  const picker=page.getByLabel("문자 템플릿 불러오기");
  await picker.selectOption({label:"도매 안내"});
  assert.equal(await draftField.inputValue(),"재입고 안내 {상품}");
  await draftField.fill("고객별 별도 문구");
  await picker.selectOption({label:"도매 안내"});
  assert.equal(await draftField.inputValue(),"재입고 안내 {상품}");
  await draftField.fill("수정된 템플릿 {상품}");
  await page.getByText("현재 초안을 템플릿으로 저장").click();
  await page.getByLabel("템플릿 이름").fill("도매 안내");
  await page.getByRole("button",{name:"같은 이름의 템플릿 업데이트"}).click();
  await page.getByText("‘도매 안내’ 템플릿을 저장했습니다.",{exact:false}).waitFor();
  assert.equal(templateStore.get("도매 안내").body,"수정된 템플릿 {상품}");
  await picker.selectOption("default");
  await page.getByLabel("상품 B코드").fill("BCE6");
  await page.getByRole("button",{name:/AAA415.*붙이는줄자/}).click();
  assert.equal(await page.getByLabel("상품 B코드").inputValue(),"BCE6-1");
  assert.match(await page.locator("aside").innerText(),/붙이는줄자/);
  await page.getByLabel("상품 B코드 · 모델명 · 모델번호").fill("없는모델");
  await page.getByText(/일치하는 모델이 없습니다/).waitFor();
  assert.ok(!(await page.locator("aside").innerText()).includes("붙이는줄자"));
  const modelQuery = page.getByLabel("상품 B코드 · 모델명 · 모델번호");
  await modelQuery.fill("aaa41");
  await page.getByRole("button",{name:/AAA415.*2미터.*BCE6-2/}).waitFor();
  await modelQuery.fill("AAA415");
  await page.getByRole("button",{name:/AAA415.*1미터 역방향.*BCE6-1/}).click();
  assert.equal(await modelQuery.inputValue(), "BCE6-1");
  await page.getByLabel("상품 B코드 · 모델명 · 모델번호").fill("줄자");
  await page.getByRole("button",{name:/AAA415.*2미터.*BCE6-2/}).waitFor();
  assert.ok(await page.getByRole("button",{name:"신청 등록"}).isDisabled());
  await page.getByRole("button",{name:/AAA415.*2미터.*BCE6-2/}).click();
  assert.equal(await page.getByLabel("상품 B코드 · 모델명 · 모델번호").inputValue(),"BCE6-2");
  await page.getByLabel("고객 휴대폰 번호").fill("01000001234");
  assert.equal(await page.getByLabel("마켓명").count(), 0);
  assert.equal(await page.getByLabel("원구매처 상품번호").count(), 0);
  assert.equal(await page.getByLabel("최저가 구매처를 문자에 추가").count(), 0);
  const originalLink = page.getByLabel("원래 구매한 상품 링크 (선택)");
  await originalLink.fill("https://domeggook.com/12345");
  await page.getByText(/연결된 상품 · 기존 상품명/).waitFor();
  const marketField = page.getByLabel("원구매처 마켓명 (선택)");
  assert.equal(await marketField.inputValue(), "도매꾹");
  await originalLink.fill("https://ownerclan.com/item/32");
  assert.equal(await marketField.inputValue(), "오너클랜");
  await marketField.fill("직접 입력한 마켓");
  assert.ok((await page.locator("aside").innerText()).includes("기존 구매하셨던 직접 입력한 마켓 링크"));
  await originalLink.fill("https://domeggook.com/12345");
  const preview = await page.locator("aside").innerText();
  assert.ok(preview.includes("기존 구매하셨던 도매꾹 링크"));
  assert.ok(preview.includes("https://domeggook.com/12345"));
  assert.doesNotMatch(preview, /AAA415|1미터 역방향|자사몰 상품/);
  assert.match(preview, /도소매사우루스 링크에서 가능합니다\s+https:\/\/dosomesaurus\.com\/product\/detail\.html\?product_no=705/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await originalLink.fill("");
  const aiPromo = page.getByLabel(/AI 사우루스 홍보 문구와 링크 추가/);
  assert.equal(await aiPromo.isChecked(), false);
  await aiPromo.check();
  assert.match(await page.locator("aside").innerText(), /https:\/\/ai-saurus\.com/);
  await page.getByRole("button", { name: "신청 등록" }).click();
  await page.getByText("입고알림 신청을 등록했습니다.").waitFor();
  assert.equal(posted.includeLowestOffer, undefined);
  assert.equal(posted.marketItem, undefined);
  assert.equal(posted.marketUrl, "");
  assert.equal(posted.includeAiSaurus, true);
  assert.equal(posted.marketName, undefined);
  assert.ok(posted.id);
  assert.equal(posted.selectedModel.modelNo, "AAA415");
  assert.equal(posted.barcode, "BCE6-2");
  assert.equal(posted.selectedModel.skuId, "fixture-second");
  await page.locator("summary").filter({hasText:"샵플링 문자 설정"}).click();
  assert.equal(await page.getByLabel("운영자 시험 수신번호").count(), 0);
  await page.getByLabel("발송 모드").selectOption("pilot");
  await page.getByRole("button", { name: "발송 설정 저장" }).click();
  await page.getByLabel("운영자 시험 수신번호").fill("01000005555");
  await page.getByRole("button", { name: "시험 문자 1건 보내기" }).click();
  await page
    .getByText("시험 문자 1건을 요청했습니다.", { exact: false })
    .waitFor();
  assert.equal(posted.action, "send-test");
  assert.equal(posted.phone, "01000005555");
  assert.ok(posted.id);
  assert.equal(posted.barcode, undefined);
  assert.ok(
    await page
      .getByRole("button", { name: "시험 문자 1건 보내기" })
      .isDisabled(),
  );
  const testId = posted.id;
  await page
    .getByRole("button", { name: "이 시험 성공 후 고객 자동 발송 켜기" })
    .click();
  await page
    .getByText("이 시험의 발송 성공 후 고객 자동 발송을 켭니다.")
    .waitFor();
  assert.deepEqual(posted, { action: "activate-after-test", id: testId });
  mode = "live";
  await page.getByRole("button",{name:"새로고침",exact:true}).click();
  await page.getByLabel("고객 휴대폰 번호").fill("01000001234");
  await page.getByRole("button",{name:"지금 시험 문자 발송"}).click();
  await page.getByRole("button",{name:"시험 발송 접수됨"}).waitFor();
  assert.equal(posted.action,"send-preview");
  assert.match(posted.expectedBody,/시험 문자/);
  const firstPreview = posted.id;
  await page.getByLabel("상품 B코드").fill("BAB2-2");
  await originalLink.fill("https://www.domeggook.com/61962753?from=lstGen");
  await page.getByText(/도소매사우루스 상품 링크를 찾지 못했습니다/).waitFor();
  assert.ok(await page.getByRole("button",{name:"지금 시험 문자 발송"}).isDisabled());
  await page.getByLabel("상품 B코드").fill("BCE6-1");
  await page.getByRole("button",{name:/AAA415.*붙이는줄자/}).click();
  await aiPromo.check();
  await draftField.fill("   재입고 {상품}   \n");
  await page.getByText(/61962753번이 없습니다/).waitFor();
  assert.ok(await page.getByRole("button",{name:"신청 등록"}).isDisabled());
  assert.ok(await page.getByRole("button",{name:"지금 시험 문자 발송"}).isDisabled());
  await originalLink.fill("https://domeggook.com/12345");
  await page.getByRole("button",{name:"지금 시험 문자 발송"}).dblclick();
  await page.getByRole("button",{name:"시험 발송 접수됨"}).waitFor();
  assert.equal(posted.action,"send-preview");
  assert.notEqual(posted.id,firstPreview);
  assert.match(posted.expectedBody, /https:\/\/dosomesaurus\.com\/product\/detail\.html\?product_no=705/);
  assert.ok(posted.expectedBody.includes("https://domeggook.com"));
  assert.match(posted.expectedBody, /AI 사우루스\nhttps:/u);
  assert.equal(posted.selectedModel.barcode,"BCE6-1");
  assert.match(posted.expectedBody,/\[시험\]/);
  assert.match(posted.expectedBody,/붙이는줄자/);
  assert.doesNotMatch(posted.expectedBody,/AAA415|1미터 역방향/);
  assert.ok(await page.getByRole("button",{name:"시험 발송 접수됨"}).isDisabled());
  assert.match(posted.expectedBody, /\n재입고 붙이는줄자/);
  assert.match(posted.expectedBody, /https:\/\/domeggook\.com\/12345\n/);
  await draftField.fill("오늘 재입고 {상품}");
  latestServerPreview = "[도소매사우루스]\n오늘 재입고 최신 모델\nhttps://dosomesaurus.com/product/detail.html?product_no=706";
  const acceptedBeforeChange = acceptedPreviews;
  await page.getByRole("button",{name:"지금 시험 문자 발송"}).click();
  await page.getByRole("button",{name:"변경된 내용으로 시험 발송"}).waitFor();
  assert.equal(acceptedPreviews, acceptedBeforeChange);
  assert.equal(await page.locator("aside p.whitespace-pre-line").textContent(), latestServerPreview);
  await page.getByRole("button",{name:"변경된 내용으로 시험 발송"}).click();
  await page.getByRole("button",{name:"시험 발송 접수됨"}).waitFor();
  assert.equal(acceptedPreviews, acceptedBeforeChange + 1);
  await draftField.fill("수정한 초안 {상품}");
  assert.ok(!(await page.locator("aside").innerText()).includes("최신 모델"));
  const product = { number: "705", options: ["ps5"] };
  await page.goto(
    "https://dosomesaurus.com/product/detail.html?product_no=705",
  );
  assert.equal(
    await page.evaluate(storefrontProbe, { ...product, options: ["ps4"] }),
    false,
  );
  assert.equal(await page.evaluate(storefrontProbe, product), false);
  assert.equal(await page.evaluate(storefrontProbe, product), true);
  assert.equal(
    await page.evaluate(storefrontProbe, { ...product, number: "706" }),
    false,
  );
  await page.setContent(
    '<h1>단품</h1><section class="action_button"><a class="btnSubmit">구매하기</a></section><input id="quantity" value="0">',
  );
  assert.equal(
    await page.evaluate(storefrontProbe, { ...product, options: [] }),
    false,
  );
  await page.locator("#quantity").fill("1");
  assert.equal(
    await page.evaluate(storefrontProbe, { ...product, options: [] }),
    true,
  );
  const job = {
    phone: "01000001234",
    sender: "01000000000",
    body: "[도소매사우루스]\n입고된 상품을 확인해 주세요.",
  };
  await page.goto("https://kt.shopling.co.kr/cmpy/sms_send_popup.phtml");
  await page.exposeFunction("recordFixtureClick", () => {
    submits++;
  });
  const form = (action) =>
    page.evaluate(
      ({ fn, job, action }) => Function("return (" + fn + ")")()(job, action),
      { fn: String(smsForm), job, action },
    );
  assert.equal((await form("fill")).ok, true);
  await page.locator('input[name="rcv_num[]"]').nth(1).fill("01000005555");
  assert.equal((await form("submit")).ok, false);
  assert.equal(submits, 0);
  await page.locator('input[name="rcv_num[]"]').nth(1).fill("");
  assert.equal((await form("submit")).ok, true);
  assert.equal(submits, 1);
  await page.goto("https://kt.shopling.co.kr/cmpy/sms_list.phtml");
  const ledger = () =>
    page.evaluate(
      ({ fn, sender, phone }) =>
        Function("return (" + fn + ")")()(sender, phone),
      { fn: String(historyRows), sender: job.sender, phone: job.phone },
    );
  assert.equal(await ledger(), null);
  await page.evaluate(() => {
    document.querySelector('input[value="검색"]').onclick = () => {
      if (
        document.querySelector("[name=srch_tp]").value === "rnum" &&
        document.querySelector("[name=srch_txt]").value === "01000001234"
      )
        document.querySelector("#initial").innerHTML = [
          "1",
          "2026-11-28 09:30:00",
          "010-0000-0000",
          "010-0000-1234",
          "시험",
          "단문",
          "성공",
          "운영자",
        ]
          .map((s) => "<td>" + s + "</td>")
          .join("");
    };
  });
  assert.equal(
    await page.evaluate(
      ({ fn, phone }) => Function("return (" + fn + ")")()("2026-11", phone),
      { fn: String(searchSmsHistory), phone: job.phone },
    ),
    true,
  );
  assert.equal((await ledger())?.[0]?.[6], "성공");
  // The Nov 29 dashboard still showed the operator while a fresh GET returned only a login redirect.
  const origin = "https://kt.shopling.co.kr";
  let dashboard = "<script>window.top.document.location = '/login.phtml';</script>";
  await page.route(origin + "/session-fixture", route => route.fulfill({contentType:"text/html", body:"[fixture-operator]"}));
  await page.route(origin + "/main.phtml", route => {
    assert.equal(route.request().method(), "GET");
    return route.fulfill({contentType:"text/html; charset=utf-8", body:dashboard});
  });
  await page.goto(origin + "/session-fixture");
  const fresh = () => page.evaluate(({fn,origin}) => Function("return (" + fn + ")")()(origin, ["fixture-operator"]),
    {fn:String(readDashboardAccount), origin});
  assert.equal((await fresh()).reason, "LOGIN_REQUIRED");
  dashboard = "<nav>[other-account] 로그아웃</nav>";
  assert.equal((await fresh()).ready, undefined);
  dashboard = "<script> /* [fixture-operator] */ </script><div>서비스 점검 중</div>";
  assert.equal((await fresh()).ready, undefined);
  dashboard = "<nav>[fixture-operator] 로그아웃</nav>";
  assert.equal((await fresh()).matchedAccount, "fixture-operator");
  console.log("PASS stale dashboard, login redirect, wrong account, unknown response, verified operator");
  await page.goto("http://127.0.0.1/captcha-fixture");
  await page.getByText(/1분 넘게 업무용 PC에서 로그인 결과가 오지 않았습니다/).waitFor();
  phoneStatus = "CANCELLED";
  await page.getByText(/이 인증 요청이 종료되었습니다/).waitFor();
  assert.equal(await page.getByText(/로그인이 완료되었습니다/).count(), 0);
  phoneStatus = "CONSUMED";
  await page.reload();
  await page.getByText(/샵플링 로그인이 완료되었습니다/).waitFor();
  console.log(
    "PASS mobile request, optional original marketplace, PS4 sold out / PS5 purchasable, isolated G6 single-recipient submit",
  );
} finally {
  await browser.close();
}
