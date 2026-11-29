import test from "node:test";
import assert from "node:assert/strict";
import {
  blankRestock,
  composeRestock,
  estimatedSmsBytes,
  operatorTestMessage,
  ownStoreLink,
  domeggookItem,
  requireRestockStoreLink,
  restockBodyHasStoreLink,
  parseRestock,
  parseRestockDetails,
  storeProductNumber,
} from "../src/lib/restockAlertCore.ts";
import { dispatchRestockJob } from "../local-agent/mobile-work-center/restock-sms.mjs";
import { matchHistory } from "../local-agent/mobile-work-center/restock-browser.mjs";

import { selectRestockListing } from "../src/lib/restockAlertListing.ts";
import { rankRestockOffers } from "../src/lib/restockMarketOffer.ts";
import { PRODUCT_GROUP_MARKET_REGISTRY } from "../src/lib/productGroupMarketRegistry.ts";

import { searchProductMasterInventoryIdentities } from "../src/lib/productMasterInventoryIdentity.ts";

test("BAB2-1 resolves two Cafe24 listings to one stable in-stock product URL", () => {
  const variant = (goodsKey) => ({goodsKey, productSaleStatus:"B", optionStatus:"B",
    productName:"카피바라 손목인형", selection:[{title:"단품",value:"단품"}]});
  const rows = [variant("119834"), variant("119785")];
  const links = [{goods_key:"119834", mall_goods_cd:"618"}, {goods_key:"119785", mall_goods_cd:"608"}];
  const lookup = (url = "", requireSale = false) => selectRestockListing(rows, rows, links, url, requireSale);
  assert.equal(lookup().url, ownStoreLink("608"));
  assert.equal(lookup(ownStoreLink("618")).number, "618");
  assert.throws(() => lookup(ownStoreLink("690")), /CATALOG/);
  rows[1].optionStatus = "C";
  assert.equal(lookup().number, "618");
  assert.equal(lookup("", true).number, "618");
  rows[0].optionStatus = "C";
  assert.throws(() => lookup("", true), /CATALOG/);
  assert.equal(lookup().number, "608");
});
test("Domeggook lookup uses the linked product identifier regardless of the editable market label", () => {
  assert.equal(domeggookItem("https://www.domeggook.com/61962753?from=lstGen","오너클랜"), "61962753");
  assert.equal(domeggookItem("https://domeggook.com/main/item/itemDomeDetail.php?no=57559328"), "57559328");
  for (const url of ["https://domeggook.com", "https://domeggook.com/123?no=456",
    "https://www.domeggook.com/go?no=123","https://other.example/123"]) {
    assert.throws(() => domeggookItem(url,"도매꾹"), /도매꾹/);
  }
  assert.equal(domeggookItem(""), "");
  assert.equal(domeggookItem("https://ownerclan.com/123"), "");
});

test("an original market URL alone cannot authorize a product test SMS", () => {
  const original = "https://www.domeggook.com/61962753?from=lstGen";
  assert.throws(() => requireRestockStoreLink(""), /도소매사우루스/);
  assert.throws(() => requireRestockStoreLink(original), /도소매사우루스/);
  assert.equal(restockBodyHasStoreLink("기존 구매하셨던 도매꾹 링크\n"+original), false);
  assert.equal(restockBodyHasStoreLink(composeRestock({...blankRestock,marketUrl:original},
    "카피바라 손목인형",requireRestockStoreLink(ownStoreLink("608")),new Date())),true);
});

test("partial model names and model numbers search all ledger pages and return verified matching B-code options", async (t) => {
  const old = process.env.PRODUCT_MASTER_INTEGRATION_SECRET;
  process.env.PRODUCT_MASTER_INTEGRATION_SECRET = "fixture";
  t.after(() => {
    if (old === undefined) delete process.env.PRODUCT_MASTER_INTEGRATION_SECRET;
    else process.env.PRODUCT_MASTER_INTEGRATION_SECRET = old;
  });
  const pages = [];
  let term = "미러";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const endpoint = new URL(url);
    if (endpoint.pathname.endsWith("/core-page")) {
      const page = Number(endpoint.searchParams.get("page"));
      assert.equal(endpoint.searchParams.get("search"), term);
      pages.push(page);
      const products = page === 1
        ? [{productName:"카메라", modelNumber:"AAA001", barcodes:["BBA7-2"]}]
        : [{productName:"사이드미러 스퀴즈", modelNumber:"AAA405", barcodes:["BBA7-1","BBA7-1","BBA8-1","invalid"]}];
      return Response.json({ok:true, pageCount:2, page, products});
    }
    assert.ok(endpoint.pathname.endsWith("/inventory-identities"));
    assert.deepEqual(JSON.parse(init.body).barcodes, ["BBA7-1","BBA8-1"]);
    return Response.json({ok:true, items:[
      {barcode:"BBA7-1", state:"READY", skuId:"opt-1", modelNo:"AAA405", productName:"사이드미러 스퀴즈", optionName:"단품", productKind:"SINGLE"},
      {barcode:"BBA8-1", state:"READY", skuId:"other", modelNo:"AAA002", productName:"변경된 모델", productKind:"SINGLE"}
    ]});
  });
  const { identities } = await searchProductMasterInventoryIdentities(" 미러 ");
  assert.deepEqual(pages, [1,2]);
  assert.deepEqual(identities.map(row => [row.barcode,row.productName]), [["BBA7-1","사이드미러 스퀴즈"]]);
  for (const number of ["aAa40", "AAA405"]) {
    term = number.toLowerCase();
    const result = await searchProductMasterInventoryIdentities(number);
    assert.deepEqual(result.identities.map(row => row.barcode), ["BBA7-1"]);
  }
});
test("lowest price follows the exact option and allowed selling accounts across all four markets", () => {
  const row = (mallKey, code, basePrice, status = "판매중") => {
    const a = PRODUCT_GROUP_MARKET_REGISTRY.find((a) => a.mallKey === mallKey);
    return {
      site: a.marketName,
      account: a.accountIdLabel,
      code,
      basePrice,
      status,
    };
  };
  const rows = [
    row("SMALL_00014", "721", 2600),
    row("SMALL_00069", "123458", 2700),
    row("SMALL_00107", "WABCDEF", 2800),
    row("SMALL_00004", "2413", 2900),
    row("SMALL_00069", "123459", 1, "삭제"),
    row("SMALL_00003", "999", 1),
    { ...row("SMALL_00069", "123456", 1), account: "unrelated" },
  ];
  for (const [i, market] of [
    "카페24",
    "도매꾹",
    "오너클랜",
    "스마트스토어",
  ].entries()) {
    const observations = [
      {
        goodsKey: "21",
        rows: rows.map((r, j) => (j === i ? { ...r, basePrice: 2000 } : r)),
      },
    ];
    const view = rankRestockOffers(
      [{ goodsKey: "21", adjustment: 250 }],
      observations,
    );
    assert.equal(view.marketCount, 4);
    assert.equal(view.offer.market, market);
    assert.equal(view.offer.price, 2250);

  }
  const t = [
    { goodsKey: "21", adjustment: 400 },
    { goodsKey: "22", adjustment: 0 },
  ];
  const more = [
    { goodsKey: "21", rows },
    { goodsKey: "22", rows: [row("SMALL_00069", "91234", 2800)] },
  ];
  assert.equal(rankRestockOffers(t, more).offer.price, 2800);
  assert.equal(rankRestockOffers(t, more.slice(0, 1)).offer, null);
  assert.equal(
    rankRestockOffers(t, [
      more[0],
      { ...more[1], rows: [row("SMALL_00014", "721", 500)] },
    ]).complete,
    false,
  );
  assert.equal(
    rankRestockOffers(
      t,
      more.map((v) => ({ ...v, rows: [] })),
    ).offer,
    null,
  );
});
const sample = { barcode: " bce6 ‐ 1 ", phone: "010-0000-1234" },
  noon = new Date("2026-11-28T03:00:00Z");
const link = ownStoreLink("705"),
  optOut = "0800000000",
  parse = (extra) => parseRestock({ ...sample, ...extra }, noon);
test("ordinary request needs only the exact B-code and one mobile number", () => {
  assert.deepEqual(parse({}), {
    barcode: "BCE6-1",
    phone: "01000001234",
    details: blankRestock,
  });
  assert.throws(() => parse({ phone: "010-0000-1234;01000009999" }));
  assert.throws(() => parse({ barcode: "ps5" }));
  for (const name of ["컨트롤러 ps4", "컨트롤러 ps5", "보관함"]) {
    const text = composeRestock(parse({}).details, name, link, noon);
    assert.ok(text.includes("요청하신 상품이 입고되었습니다.\n" + name + "\n"));
  }
  assert.equal(
    storeProductNumber(
      "https://andy801.cafe24.com/product/게임패드/705/category/47/display/1/",
    ),
    "705",
  );
  assert.throws(() =>
    parse({
      storeUrl:
        "https://dosomesaurus.com.evil.example/product/detail.html?product_no=705",
    }),
  );
});
test("optional original product URL is included once and invalid links are rejected", () => {
  const original = "https://domeggook.com/12345678";
  const text = composeRestock(parse({marketUrl: original}).details, "상품", link, noon);
  assert.ok(text.includes("기존 구매하셨던 도매꾹 링크\n" + original));
  assert.ok(composeRestock(parse({marketUrl: link}).details, "상품", link, noon).split(link).length === 2);
  assert.throws(() => parse({ marketUrl: "javascript:alert(1)" }));
  assert.throws(() =>
    parse({ marketUrl: "https://private@mall.example/item/1" }),
  );
  assert.throws(() => parse({ body: "무조건 최저가입니다." }));
});
test("original marketplace labels follow the host or the operator's explicit name", () => {
  for (const [marketUrl, marketName, label] of [
    ["https://www.domeggook.com/47653458?from=lstGen", undefined, "도매꾹"],
    ["https://ownerclan.com/V2/product/view.php?selfcode=W12345", undefined, "오너클랜"],
    ["https://mall.example/item/32", "소매몰", "소매몰"],
    ["https://www.domeggook.com/12", "도매매", "도매매"],
    ["https://domeggook.com.example/item", undefined, "상품"],
  ]) {
    const { details } = parse({marketUrl, marketName});
    assert.ok(composeRestock(details, "상품", link, noon).includes("기존 구매하셨던 " + label + " 링크\n" + marketUrl));
  }
  assert.throws(() => parse({marketName: "몰\n다른 줄", marketUrl: link}));
});
test("retired fields are ignored and the invitation leads directly to the product", () => {
  const { details } = parse({ marketName: "도매꾹", storeUrl: "https://andy801.cafe24.com/product/상품/608/" });
  assert.equal(details.marketName, undefined);
  const url = ownStoreLink("608");
  const invitation = "사업자용 최저가 주문은 아래 도소매사우루스 링크에서 가능합니다";
  const body = composeRestock(details, "카피바라", details.storeUrl, noon);
  assert.ok(body.endsWith(invitation + "\n" + url));
  assert.doesNotMatch(body, /자사몰 상품|문의하신 도매꾹|AI 사우루스/);
  const legacy = { ...details, body: "안녕하세요 고객님\n도소매사우루스에서 주문하실 수 있습니다." };
  assert.ok(composeRestock(legacy, "상품", url, noon).includes("안녕하세요 고객님\n" + invitation + "\n" + url));
  assert.ok(!composeRestock(details, "상품", "", noon).includes(invitation));
});
test("AI Saurus adds its public URL once with consent and configured advertising hours", () => {
  const { details } = parse({ includeAiSaurus: true, marketName: "도매꾹" });
  assert.equal(details.includeAiSaurus, true);
  const compose = (d, date, number) => composeRestock(d, "상품", link, date, number);
  const text = compose(details, noon, optOut);
  assert.match(text, /^\(광고\)/);
  assert.ok(text.includes(link));
  assert.match(text, /AI 사우루스\nhttps:\/\/ai-saurus\.com\n무료수신거부/);
  for (const fallback of [compose(details, noon, ""), compose(details, new Date("2026-11-28T12:00:00Z"), optOut), compose(parse({includeAiSaurus:"true"}).details, noon, optOut)])
    assert.doesNotMatch(fallback, /ai-saurus|AI 사우루스|무료수신거부/);
});
test("displayed test draft uses the same trimmed fields and canonical market URL as the send request", () => {
  const form = { ...sample, body: "  알림 {상품}  \r\n", marketName: " 도매꾹 ", marketUrl: "https://domeggook.com", marketItem: " 123 " };
  const display = composeRestock(parseRestockDetails(form, noon), "상품", link, noon);
  const send = composeRestock(parseRestock(form, noon).details, "상품", link, noon);
  assert.equal(display, send);
  assert.ok(display.includes("\n알림 상품\n기존 구매하셨던 도매꾹 링크\nhttps://domeggook.com/\n"));
  assert.notEqual(composeRestock({ ...blankRestock, ...form }, "상품", link, noon), send);
});
test("pending legacy requests send only the model name and optional original link", () => {
  const selectedModel = {barcode: "BBA7-1", skuId: "fixture", modelNo: "AAA405", productName: "사이드미러 스퀴즈", optionName: "단품"};
  const legacy = { ...blankRestock, selectedModel, includeLowestOffer: true, promotion: true, comparedAt: noon.toISOString(), marketName: "도매꾹", marketItem: "123", ownPrice: 100, marketPrice: 200 };
  const body = composeRestock(legacy, "다른 이름", link, noon, optOut);
  assert.ok(body.includes("\n사이드미러 스퀴즈\n"));
  assert.doesNotMatch(body, /AAA405|단품|도매꾹|판매가|무료수신거부/);
  assert.equal(parse(legacy).details.includeLowestOffer, undefined);
});
test("a lost submit response moves exclusively to history reconciliation", async () => {
  const log = [];
  let submits = 0;
  const call = async (e) => {
    log.push(e.action);
    return { claimed: true };
  };
  const g6 = async (_, handle) =>
    handle(120, async () => {
      submits++;
      throw Error("detached");
    });
  await assert.rejects(
    dispatchRestockJob(
      { kind: "prepare", id: "a" },
      call,
      async () => true,
      g6,
    ),
  );
  await dispatchRestockJob(
    { kind: "history", id: "a" },
    call,
    async () => assert.fail(),
    g6,
    async () => log.push("history"),
  );
  assert.deepEqual(log, ["claim", "history"]);
  assert.equal(submits, 1);
});

test("a logged-out G6 tab closes and releases its SMS lease before human login recovery", async () => {
  const events = [];
  const job = {
    kind: "operator_test",
    mode: "pilot",
    product: null,
    id: "pending-test",
  };
  const call = async ({ action, note }) => {
    events.push([action, note]);
  };
  const openG6 = async (_job, _submit, loginRequired) => {
    loginRequired();
    events.push("G6 closed");
    return false;
  };
  const recover = async (id, release) => {
    if (release) return true;
    events.push(["recover", id]);
    return false;
  };
  await dispatchRestockJob(
    job,
    call,
    () => assert.fail(),
    openG6,
    undefined,
    recover,
  );
  assert.deepEqual(events, [
    "G6 closed",
    ["defer", "SHOPLING"],
    ["recover", job.id],
  ]);
});

test("an active phone challenge keeps G6 closed and preserves an existing send attempt", async () => {
  for (const kind of ["operator_test", "history"]) {
    const events = [];
    const job = { kind, mode: "pilot", product: null, id: "waiting" };
    const recover = async (id, release) => {
      await release();
      events.push(["login", id]);
      return false;
    };
    await dispatchRestockJob(
      job,
      async (e) => events.push([e.action, e.note]),
      () => assert.fail(),
      () => assert.fail(),
      () => assert.fail(),
      recover,
    );
    assert.deepEqual(
      events,
      kind === "history"
        ? [["login", job.id]]
        : [
            ["defer", "SHOPLING"],
            ["login", job.id],
          ],
    );
  }
});
test("a sold-out option, canceled claim or lost claim response never clicks send", async () => {
  const calls = [],
    call = async (a) => {
      calls.push(a.action);
      return { claimed: false };
    };
  let clicks = 0;
  const g6 = async (_, handle) =>
    handle(120, async () => {
      clicks++;
    });
  await dispatchRestockJob({ kind: "prepare" }, call, async () => false, g6);
  await dispatchRestockJob({ kind: "prepare" }, call, async () => true, g6);
  await assert.rejects(
    dispatchRestockJob(
      { kind: "prepare" },
      async () => {
        throw Error("network");
      },
      async () => true,
      g6,
    ),
  );
  assert.deepEqual(calls, ["defer", "claim"]);
  assert.equal(clicks, 0);
});
test("a designated second phone gets one short operator test only in pilot, without a stock event", async () => {
  const bytes = estimatedSmsBytes(operatorTestMessage);
  assert.ok(bytes > 0 && bytes <= 90);
  const job = {
    id: "pilot",
    kind: "operator_test",
    mode: "pilot",
    product: null,
    sender: "01000000000",
    phone: "01000001234",
    body: operatorTestMessage,
  };
  const calls = [];
  let clicks = 0;
  let claimed = false;
  const claim = async (a) => {
    calls.push(a);
    if (a.action !== "claim" || claimed) return { claimed: false };
    claimed = true;
    return { claimed: true };
  };
  const g6 = (length) => async (j, handle) => {
    assert.equal(j.phone, "01000001234");
    return handle(
      length,
      async () => {
        clicks++;
      },
      1,
    );
  };
  const store = () => assert.fail("operator test attempted a product lookup");
  for (const mode of ["off", "live"])
    await dispatchRestockJob({ ...job, mode }, claim, store, g6(bytes));
  assert.equal(calls.length, 0);
  await dispatchRestockJob(job, claim, store, g6(91));
  assert.equal(calls[0].note, "LENGTH");
  await dispatchRestockJob(job, claim, store, g6(bytes));
  await dispatchRestockJob(job, claim, store, g6(bytes));
  assert.equal(calls[1].purchasable, false);
  assert.equal(calls[1].product, null);
  assert.equal(clicks, 1);
});
test("G6 history requires sender, phone, content, time and a single success", () => {
  const job = {
    at: "2026-11-28T03:00:00Z",
    sender: "01000000000",
    phone: "01000001234",
    body: "문의하신 상품\n상품번호 123",
  };
  const row = [
    "3",
    "2026-11-28 12:00:01",
    "010-0000-0000",
    "010-0000-1234",
    "문의하신 상품\n상품번호 123",
    "장문",
    "성공",
    "운영자",
  ];
  assert.equal(matchHistory([row], job).outcome, "MATCH");
  assert.equal(matchHistory([row, row], job).outcome, "AMBIGUOUS");
  for (const [i, value] of [
    [1, "2026-11-28 11:59:00"],
    [2, "01000000001"],
    [3, "01000000000"],
    [4, "다른 본문"],
    [6, "진행중"],
  ]) {
    const copy = [...row];
    copy[i] = value;
    assert.equal(matchHistory([copy], job).outcome, "MISSING");
  }
  assert.equal(
    matchHistory([[...row.slice(0, 6), "실패"]], job).outcome,
    "FAILED",
  );
});

test("live preview can send a long model SMS once without creating a storefront purchase check", async () => {
  const job = { kind: "preview_test", mode: "live", id: "form", product: null, body: "시험" };
  let clicks = 0;
  let claims = 0;
  const call = async (r) => {
    if (r.action !== "claim") return {};
    assert.equal(r.purchasable, false);
    return {claimed: ++claims === 1};
  };
  const dispatch = (mode, bytes) => dispatchRestockJob({...job, mode}, call,
    () => assert.fail("manual preview should not verify storefront stock"),
    async (_, handle) => handle(bytes, async () => { clicks++; }, 3));
  await dispatch("off", 100);
  await dispatch("live", 2001);
  assert.equal(claims,0);
  await dispatch("live", 110);
  await dispatch("live", 110);
  assert.equal(clicks,1);
});

test("a long SMS receipt can omit line breaks while preserving in-line spaces and uniqueness", () => {
  const job = { body: "[시험]\n[도소매사우루스]\n입고 안내\n다시 주문", at: "2026-11-29T04:55:55Z", sender: "01000000001", phone: "01000000002" };
  const row = ["2", "2026-11-29 13:55:56", job.sender, job.phone, "[시험][도소매사우루스]입고 안내다시 주문", "장문", "성공", "operator"];
  assert.equal(matchHistory([row], job).outcome, "MATCH");
  assert.equal(matchHistory([row, [...row]], job).outcome, "AMBIGUOUS");
  const changed = [...row];
  changed[4] = changed[4].replace("입고 안내", "입고안내");
  assert.equal(matchHistory([changed], job).outcome, "MISSING");
});
