import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { keywordResponse, usageCheckpoint, withSeoUsage } from "../src/lib/seoKeywordUsage.ts";

test("유료 단계 예약 후 병렬 사용량을 회차별로 분리하고 원문을 제외한다", async t => {
  const reserved = [];
  const mock = t.mock.method(globalThis, "fetch", async url => {
    assert.ok(reserved.includes(url));
    return Response.json({ model: "model-test", output: "private text", usage: {
      input_tokens: url === "a" ? 20 : 8, output_tokens: 7, input_tokens_details: { cached_tokens: 4 },
    } });
  });
  const results = await Promise.all(["a","b"].map(label =>
    withSeoUsage(label, {}, async state => {
      assert.equal(state.keywordUsagePending, label);
      reserved.push(label);
    }, async () => {
      const responses = await Promise.all([1, 2].map(() => keywordResponse(label, {})));
      assert.equal((await responses[0].json()).output, "private text");
      return usageCheckpoint({ keep: true });
    })));
  assert.equal(mock.mock.callCount(), 4);
  assert.equal(reserved.length, 2);
  for (const [i, state] of results.entries()) {
    assert.equal(state.keywordUsagePending, null);
    assert.equal(state.keep, true);
    assert.equal(state.keywordUsage.length, 2);
    assert.doesNotMatch(JSON.stringify(state), /private text/);
    assert.deepEqual(state.keywordUsage[0], {stage:i?"b":"a", model:"model-test", input:i?8:20, output:7, cached:4, http:200, status:"measured"});
  }
  const later = await withSeoUsage("final", results[0], async () => {}, async () => {
    await keywordResponse("a", {});
    return usageCheckpoint(results[0]);
  });
  assert.equal(later.keywordUsage.length, 3);
  assert.equal(results[0].keywordUsage.length, 2);
});
test("응답 유실·사용량 누락·예약 실패 뒤 유료 재실행 차단", async t => {
  const call = t.mock.method(globalThis, "fetch", async url => {
    if (url === "lost") throw new Error("timed out");
    return Response.json({ model: "test", usage: { input_tokens: 3 } });
  });
  await withSeoUsage("start", {}, async () => { throw Error("lease lost"); }, async () => {
    await assert.rejects(keywordResponse("a", {}), /lease lost/);
    assert.throws(() => usageCheckpoint({}), /예약/);
  });
  assert.equal(call.mock.callCount(), 0);
  for (const label of ["lost", "missing"]) {
    let persisted;
    await withSeoUsage(label, {}, async state => { persisted = state; }, async () => {
      await assert.rejects(keywordResponse(label, {}));
      await assert.rejects(keywordResponse(label, {}), /앞선/);
      assert.throws(() => usageCheckpoint({}), /미확인/);
      assert.equal(usageCheckpoint({}, true).keywordUsagePending, label);
    });
    assert.throws(() => withSeoUsage(label, persisted, async () => {}, async () => keywordResponse(label, {})), /보류/);
  }
  assert.equal(call.mock.callCount(), 2);
});
test("직접 고른 단일 상품을 필터 전체로 바꾸거나 숨은 선택을 전송하지 않는다", async () => {
  const src=readFileSync("public/product-launch-tracker-app/optimized-app.js","utf8");
  const body=src.slice(src.indexOf("async function startSeoShoplingOneClick"),src.indexOf("async function applyBulkStatus"));
  const run = new Function("state","document","elements","window","showToast","selectFilteredSeoReadyItems","SEO_SHOPLING_ONE_CLICK_EVENT","CustomEvent",
    body+"; return startSeoShoplingOneClick();");
  for (const [ids,visible,expected] of [[["a"],["a"],1],[["a"],["b"],0],[["a","b"],["a"],0],[[],[],3]]) {
    let sent=0, selected=0;
    await run({selectedIds:new Set(ids),detailOnlyIds:new Set()}, {querySelectorAll:()=>visible.map(id=>({closest:()=>({dataset:{id}})}))},
      {seoShoplingOneClick:{}}, {dispatchEvent:e=>{sent=e.detail.selectedCount;}}, ()=>{},async()=>{selected++;return 3;},
      "run",class Event {constructor(_,options){this.detail=options.detail;}});
    assert.equal(sent,expected);
    assert.equal(selected,ids.length?0:1);
  }
});
