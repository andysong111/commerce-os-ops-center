import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompletedProductActions } from "../src/app/ai-saurus-bulk-detail/AiSaurusReviewDecisions.tsx";

import Status from "../src/app/ai-saurus-bulk-detail/AiSaurusCardStatus.tsx";
import Links from "../src/app/ai-saurus-bulk-detail/AiSaurusCardLinks.tsx";
import Decisions from "../src/app/ai-saurus-bulk-detail/AiSaurusReviewDecisions.tsx";
import { SAURUS_UNBILLED_EXPIRY } from "../src/lib/aiSaurusBulkDetailTypes.ts";

test("only working B-code cards spin and existing unbilled expiry exposes unlimited recollection", () => {
  const item={id:"p1",stage:"running",attempts:2,dispatch:{attempt:"b".repeat(64)}};
  const render=(stage,phase)=>renderToStaticMarkup(createElement(Status,{item:{...item,stage},phase,fallback:stage}));
  for(const phase of ["collecting","started"]) assert.match(render("running",phase),/data-saurus-spinner/);
  for(const phase of ["review","failed","attention"]) assert.doesNotMatch(render("running",phase),/data-saurus-spinner/);
  for(const stage of ["waiting_connection","failed","approved","rejected"]) assert.doesNotMatch(render(stage),/data-saurus-spinner/);
  assert.match(renderToStaticMarkup(createElement(Links,{batchId:"b",item})),/<details[^>]*>.*저장된 링크 보기/);
  const expired=renderToStaticMarkup(createElement(Decisions,{item:{...item,stage:"failed",error:SAURUS_UNBILLED_EXPIRY},busy:false,decide:assert.fail}));
  assert.match(expired,/다시 수집 · 횟수 제한 없음/);
  assert.doesNotMatch(expired,/disabled=""/);
});

test("completed product cards expose one retry beside image review for pending and approved results", () => {
  const card = (stage, attempts) => renderToStaticMarkup(createElement(CompletedProductActions, {
    item: { stage, attempts, receipt: { transferReceiptId: "1e31fa04-ed07-43e3-8573-b0988d195cc3" } }, busy: false,
    error: "", decide: assert.fail, onOpen: assert.fail,
  }));
  for (const stage of ["awaiting_review", "approved"]) {
    assert.match(card(stage, 1), /이미지 검수<\/button>.*재시도 · 1회 남음<\/button>/);
    assert.doesNotMatch(card(stage, 1), /disabled=""|승인 거절|URL 저장/);
    assert.match(card(stage, 2), /<button[^>]*disabled=""[^>]*>재시도 사용 완료<\/button>/);
  }
  assert.doesNotMatch(card("approving", 1), /재시도/);
  assert.equal(card("rejected", 1), "");
});
