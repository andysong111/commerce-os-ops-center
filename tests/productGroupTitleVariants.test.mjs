import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getMarketsForProductGroup, getShoppingMallIdsForProductGroup } from "../src/lib/productGroupMarketRegistry.ts";
import { buildExpandedGroupMarketApplyItems, buildGroupTitleVariant, buildMallSpecificTitleVariant, extractSafeAttributeModifiers } from "../src/lib/productTitleVariants.ts";

function source(productGroup = "도매1") { return { goodsKey: "G1", productGroup, productGroupType: productGroup.startsWith("소매") ? "소매" : "도매", groupSuffix: "a", baseTitle: "미니 스텐 수납 정리 주방 세트 게임패드 컨트롤러", originalTitle: "미니 스텐 수납 정리 주방 세트", siteSrch: "미니, 스텐, 수납, 정리, 주방, 세트, 깔끔" }; }
function row(productGroup = "도매1", goodsKey = "G1") { return { ...source(productGroup), goodsKey, mallKey: "SMALL_00004", originalTitle: "미니 스텐 수납 정리 주방 세트", recommendedTitle: "미니 스텐 수납 정리 주방 세트 게임패드 컨트롤러", originalSiteSrch: "미니, 수납", recommendedSiteSrch: "미니, 스텐, 수납, 정리, 주방, 세트, 깔끔, 게임패드, 컨트롤러, 조이스틱", editedTitle: "미니 스텐 수납 정리 주방 세트 게임패드 컨트롤러", editedSiteSrch: "미니, 스텐, 수납, 정리, 주방, 세트, 깔끔, 게임패드, 컨트롤러, 조이스틱", editedMallKey: "SMALL_00004", reviewStatus: "approved", classification: "manual_review", sourceRowIndex: 1, ptnGoodsCd: "PTN", groupSuffix: productGroup === "도매4" ? "d" : productGroup === "소매1" ? "e" : "a", productGroupStatus: "ok", blockReason: "", warningFlags: "", manualCandidateKeywords: "" }; }

const EXPECTED_AUTOMATED_MALL_IDS = {
  도매1: ["SMALL_00014", "SMALL_00069", "SMALL_00107", "SMALL_00116", "SMALL_00179", "SMALL_00177"],
  도매2: ["SMALL_00069", "SMALL_00107", "SMALL_00116"],
  도매3: ["SMALL_00069", "SMALL_00107", "SMALL_00116"],
  도매4: ["SMALL_00069"],
  소매1: ["SMALL_00001", "SMALL_00002", "SMALL_00003", "SMALL_00004", "SMALL_00005", "SMALL_00012", "SMALL_00019", "SMALL_00101", "SMALL_00112", "SMALL_00130", "SMALL_00168", "SMALL_00194"],
  소매2: ["SMALL_00001", "SMALL_00002", "SMALL_00003", "SMALL_00012", "SMALL_00194"],
};

test("productGroupMarketRegistry matches the automated Shopling group scope", () => {
  for (const [group, mallIds] of Object.entries(EXPECTED_AUTOMATED_MALL_IDS)) {
    assert.deepEqual(getShoppingMallIdsForProductGroup(group), mallIds, group);
    assert.equal(getMarketsForProductGroup(group).length, mallIds.length, group);
  }
  assert.ok(getMarketsForProductGroup("도매1").some((m) => m.mallKey === "SMALL_00069" && m.marketName === "도매꾹" && m.accountIdLabel === "andy8010"));
  assert.ok(getMarketsForProductGroup("소매1").some((m) => m.mallKey === "SMALL_00004" && m.marketName === "스마트스토어" && m.accountIdLabel === "andy8010@naver.com"));
  assert.ok(getMarketsForProductGroup("소매2").some((m) => m.mallKey === "SMALL_00194" && m.marketName === "토스쇼핑" && m.accountIdLabel === "andy80101@naver.com"));
  const automatedNames = new Set(Object.keys(EXPECTED_AUTOMATED_MALL_IDS).flatMap((group) => getMarketsForProductGroup(group).map((market) => market.marketName)));
  for (const manuallyCategorizedMall of ["도매창고", "셀링콕", "도매아토즈", "셀리어스", "도매의신"]) {
    assert.equal(automatedNames.has(manuallyCategorizedMall), false, manuallyCategorizedMall);
  }
});

test("safe modifier extraction uses source only", () => {
  assert.deepEqual(extractSafeAttributeModifiers({ ...source(), baseTitle: "미니 게임패드 컨트롤러 조이스틱", originalTitle: "", siteSrch: "" }).sizeShape, ["미니"]);
  const modifiers = extractSafeAttributeModifiers({ ...source(), baseTitle: "게임패드", siteSrch: "수납, 정리" });
  assert.ok(modifiers.function.includes("수납") && modifiers.function.includes("정리"));
  assert.equal(extractSafeAttributeModifiers({ ...source(), baseTitle: "방수 게임패드", siteSrch: "" }).material.includes("방수"), false);
  assert.equal(Object.values(extractSafeAttributeModifiers({ ...source(), baseTitle: "게임패드 컨트롤러", originalTitle: "", siteSrch: "" })).flat().length, 0);
});

test("group and mall title variants are differentiated and safe", () => {
  const titles = ["도매1", "도매2", "도매3", "도매4", "소매1", "소매2"].map((group) => buildGroupTitleVariant(source(group)).groupTitle);
  assert.ok(new Set(titles).size > 1);
  for (const title of titles) { assert.ok(title.length > 0); const words = title.split(/\s+/); assert.equal(words.length, new Set(words).size); }
  const markets = getMarketsForProductGroup("도매1");
  const a = buildMallSpecificTitleVariant(source("도매1"), markets[0]);
  const b = buildMallSpecificTitleVariant(source("도매1"), markets[1]);
  assert.notEqual(a.mallTitle, b.mallTitle);
  assert.equal(a.mallTitle, buildMallSpecificTitleVariant(source("도매1"), markets[0]).mallTitle);
});

test("apply plan expansion counts, blocking, and duplicate goods/mall removal", () => {
  assert.equal(buildExpandedGroupMarketApplyItems([row("도매1")], true).items.length, 6);
  assert.equal(buildExpandedGroupMarketApplyItems([row("도매2")], true).items.length, 3);
  assert.equal(buildExpandedGroupMarketApplyItems([row("도매3")], true).items.length, 3);
  assert.equal(buildExpandedGroupMarketApplyItems([row("소매1")], true).items.length, 12);
  assert.equal(buildExpandedGroupMarketApplyItems([row("소매2")], true).items.length, 5);
  assert.equal(buildExpandedGroupMarketApplyItems([row("도매4")], true).items.length, 1);
  assert.equal(buildExpandedGroupMarketApplyItems([row("미등록")], true).blockedRows.length, 1);
  assert.equal(buildExpandedGroupMarketApplyItems([row("도매4", "G1"), row("도매4", "G1")], true).items.length, 1);
});

test("UI source includes group variant controls and security-sensitive strings are absent", () => {
  const ui = readFileSync("src/app/keyword-review-queue/page.tsx", "utf8");
  for (const text of ["상품그룹별 상품명 차별화", "상품그룹별 속성 꾸밈어 적용", "상품그룹에 연결된 모든 쇼핑몰로 적용 대상 확장", "상품그룹/쇼핑몰별 상품명 미리보기", "상품에 실제로 확인되는 속성만 꾸밈어로 사용합니다", "미확인 속성, 인증, 방수, 최저가 등 위험 표현은 자동 추가하지 않습니다"]) assert.ok(ui.includes(text));
  const all = readFileSync("src/lib/productTitleVariants.ts", "utf8") + ui;
  const blockedTerms = ["child_" + "process", "shell" + ": true", "Power" + "Shell", "API_" + "AUTH_KEY", "LOGIN_" + "PASSWORD", "localStorage.setItem(\"" + "token", "raw " + "XML"];
  for (const bad of blockedTerms) assert.equal(all.includes(bad), false);
});

test("keyword review SaaS workflow source includes beginner guidance and safety copy", () => {
  const ui = readFileSync("src/app/keyword-review-queue/page.tsx", "utf8");
  for (const text of [
    "Step 1. 상품명 후보 선택",
    "Step 2",
    "Step 3",
    "Step 4",
    "Step 5",
    "상품그룹별 상품명 미리보기",
    "적용 계획 생성",
    "dry_run 실행 준비",
    "먼저 승인된 상품명이 필요합니다",
    "승인된 상품명이 필요합니다",
    "승인 → 상품그룹 미리보기 → 적용 계획 생성",
    "고급 검토 옵션 열기",
    "이 단계는 아직 샵플링에 반영하지 않습니다",
    "실제 반영 버튼을 누르기 전까지 상품명은 변경되지 않습니다",
  ]) assert.ok(ui.includes(text), text);
});

test("keyword review preview button explains disabled state and enables after approval", () => {
  const ui = readFileSync("src/app/keyword-review-queue/page.tsx", "utf8");
  assert.match(ui, /disabled=\{approvedCount === 0\}/);
  assert.match(ui, /approvedCount === 0 \? "승인된 상품명이 필요합니다" : "상품그룹\/쇼핑몰별 상품명 미리보기"/);
  assert.match(ui, /approvedCount > 0/);
});

test("guided action approves first candidates and only generates previews", () => {
  const ui = readFileSync("src/app/keyword-review-queue/page.tsx", "utf8");
  const guided = ui.slice(ui.indexOf("function runGuidedApprovalPreviewPlan"), ui.indexOf("function generateGroupPreview"));
  assert.match(guided, /approveFirstCandidateRows\(rows\)/);
  assert.match(guided, /createGroupVariantPreviewRows/);
  assert.match(guided, /buildKeywordShoplingPayloadPreview/);
  assert.doesNotMatch(guided, /dispatch|fetch\s*\(|run\("apply"|keywordShoplingApply/i);
});

test("keyword review defaults to product group automatic mall expansion", () => {
  const ui = readFileSync("src/app/keyword-review-queue/page.tsx", "utf8");
  for (const text of [
    "상품그룹 기준으로 연결 쇼핑몰이 자동 선택됩니다",
    "mall_key는 상품그룹 설정에 따라 자동으로 결정됩니다",
    "사용자는 쇼핑몰을 직접 선택하지 않아도 됩니다",
    "상품그룹이 확인되지 않은 행은 적용 계획에서 차단됩니다",
    "상품그룹 기준 적용 계획 생성",
    "연결 쇼핑몰 자동 확장",
  ]) assert.ok(ui.includes(text), text);
  for (const removedText of [
    "현재는 선택 쇼핑몰 " + "1개 기준입니다",
    "연결 쇼핑몰 " + "전체로 확장",
    "single mall " + "default",
    "group expansion " + "opt-in",
  ]) assert.equal(ui.includes(removedText), false, removedText);
});

test("keyword review UI security forbids direct secret and shell patterns", () => {
  const ui = readFileSync("src/app/keyword-review-queue/page.tsx", "utf8");
  const blockedTerms = ["child_" + "process", "shell" + ": true", "Power" + "Shell", "power" + "shell", "API_" + "AUTH_KEY", "LOGIN_" + "PASSWORD", "password " + "literal", "secret " + "literal", "https://api." + "shopling", "localStorage.setItem(\"" + "token"];
  for (const bad of blockedTerms)
    assert.equal(ui.includes(bad), false, bad);
});
