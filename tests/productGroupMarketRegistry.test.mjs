import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PRODUCT_GROUP_MARKET_REGISTRY,
  EXPECTED_MALL_TITLE_COUNT,
  SEO_TITLE_GROUP_QUOTAS,
  issuedMallTitleCount,
  hasCurrentMallTitleTargets,
  receiptMarketAccounts,
  getMarketsForProductGroup,
  getShoppingMallIdsForProductGroup,
} from "../src/lib/productGroupMarketRegistry.ts";

import { PRICE_POLICY_MALLS } from "../src/lib/shoplingPriceMarkets.ts";
import { INTERNAL_PRICE_GROUP_MALLS } from "../src/lib/internalChinaPriceGroupPolicy.ts";
import { shoplingCatalogMarkets } from "../src/lib/receiptUniverseMallCatalog.ts";

const EXPECTED = {
  도매1: [
    ["카페24(1.9)", "SMALL_00014"],
    ["도매꾹", "SMALL_00069"],
    ["오너클랜", "SMALL_00107"],
    ["셀파", "SMALL_00116"],
    ["투비즈온", "SMALL_00179"],
    ["온채널", "SMALL_00177"],
  ],
  도매2: [
    ["도매꾹", "SMALL_00069"],
    ["오너클랜", "SMALL_00107"],
    ["셀파", "SMALL_00116"],
  ],
  도매3: [
    ["도매꾹", "SMALL_00069"],
    ["오너클랜", "SMALL_00107"],
    ["셀파", "SMALL_00116"],
  ],
  도매4: [["도매꾹", "SMALL_00069"]],
  소매1: [
    ["옥션", "SMALL_00001"],
    ["지마켓", "SMALL_00002"],
    ["11번가", "SMALL_00003"],
    ["스마트스토어", "SMALL_00004"],
    ["GS SHOP", "SMALL_00005"],
    ["쿠팡", "SMALL_00012"],
    ["신세계몰(SSG)", "SMALL_00019"],
    ["카카오톡 스토어", "SMALL_00101"],
    ["에이블리", "SMALL_00112"],
    ["롯데ON", "SMALL_00130"],
    ["인큐텐", "SMALL_00168"],
    ["토스쇼핑", "SMALL_00194"],
  ],
  소매2: [
    ["옥션", "SMALL_00001"],
    ["지마켓", "SMALL_00002"],
    ["11번가", "SMALL_00003"],
    ["쿠팡", "SMALL_00012"],
    ["토스쇼핑", "SMALL_00194"],
  ],
};

test("Shopling product groups expand only to the approved automated malls and IDs", () => {
  for (const [group, expected] of Object.entries(EXPECTED)) {
    const markets = getMarketsForProductGroup(group);
    assert.deepEqual(
      markets.map((market) => [market.marketName, market.mallKey]),
      expected,
      group,
    );
    assert.deepEqual(
      getShoppingMallIdsForProductGroup(group),
      expected.map(([, mallId]) => mallId),
      `${group} mall IDs`,
    );
  }
  assert.equal(PRODUCT_GROUP_MARKET_REGISTRY.length, 30);
});

test("manual-category malls stay outside automatic product-group expansion", () => {
  const automatedNames = new Set(PRODUCT_GROUP_MARKET_REGISTRY.map((market) => market.marketName));
  for (const manualMall of ["셀링콕", "도매아토즈", "셀리어스", "도매의신"]) {
    assert.equal(automatedNames.has(manualMall), false, manualMall);
  }
});

test("product upload expansion continues to send the registry mallKey as Shopling mall_key", () => {
  const source = readFileSync("src/lib/productTitleVariants.ts", "utf8");
  assert.match(source, /getMarketsForProductGroup/);
  assert.match(source, /mall_key:\s*market\.mallKey/);
});

test("title inventory quotas and registered account identities stay aligned before first listing", () => {
  const accounts = PRODUCT_GROUP_MARKET_REGISTRY;
  assert.equal(EXPECTED_MALL_TITLE_COUNT, accounts.length);
  for (const [group, rows] of Object.entries(EXPECTED)) {
    assert.equal(SEO_TITLE_GROUP_QUOTAS[group], rows.length);
  }
  assert.ok(hasCurrentMallTitleTargets([...accounts].reverse()));
  assert.equal(hasCurrentMallTitleTargets(accounts.slice(1)), false);
  assert.equal(hasCurrentMallTitleTargets([accounts[1], ...accounts.slice(1)]), false);
  for (const account of accounts) {
    assert.deepEqual(receiptMarketAccounts(account.mallKey, account.accountIdLabel), [account]);
    assert.deepEqual(receiptMarketAccounts(account.mallKey, "unrecognized-account"), []);
    for (const change of [{ accountIdLabel: "other" }, { productGroup: "기타" }]) {
      const changed = accounts.map((a) => a === account ? { ...a, ...change } : a);
      assert.equal(hasCurrentMallTitleTargets(changed), false);
    }
  }
});

test("issued title batches preserve the original 29-account scope", () => {
  assert.equal(issuedMallTitleCount(29), 29);
  assert.equal(issuedMallTitleCount(EXPECTED_MALL_TITLE_COUNT), EXPECTED_MALL_TITLE_COUNT);
  for (const count of [null, undefined, 0, -1, 28, EXPECTED_MALL_TITLE_COUNT + 1, "NaN"]) {
    assert.throws(() => issuedMallTitleCount(count), /원래 접수/);
  }
});

test("closed 도매창고 stays discoverable for old links but cannot be registered or priced", () => {
  const code = "SMALL_00071";
  assert.equal(shoplingCatalogMarkets[code], "도매창고");
  assert.equal(PRODUCT_GROUP_MARKET_REGISTRY.some(row => row.mallKey === code || row.marketName === "도매창고"), false);
  assert.equal(PRICE_POLICY_MALLS.some(([key, name]) => key === code || name === "도매창고"), false);
  assert.equal(Object.values(INTERNAL_PRICE_GROUP_MALLS).flat().some(row => row.mallKey === code), false);
});

test("Onchannel joins wholesale1 while SSG retains its single retail1 account and code", () => {
  assert.deepEqual(SEO_TITLE_GROUP_QUOTAS, { 도매1: 6, 도매2: 3, 도매3: 3, 도매4: 1, 소매1: 12, 소매2: 5 });
  assert.equal(PRICE_POLICY_MALLS.length, 24);
  assert.equal(new Set(PRICE_POLICY_MALLS.map(([key]) => key)).size, 24);
  for (const [code, group, name] of [
    ["SMALL_00177", "도매1", "온채널"],
    ["SMALL_00019", "소매1", "신세계몰(SSG)"],
  ]) {
    const accounts = PRODUCT_GROUP_MARKET_REGISTRY.filter(a => a.mallKey === code);
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].productGroup, group);
    assert.equal(accounts[0].marketName, name);
    assert.equal(accounts[0].accountIdLabel, "andy8010@naver.com");
    assert.equal(shoplingCatalogMarkets[code], name);
    assert.deepEqual(PRICE_POLICY_MALLS.filter(([key]) => key === code), [[code, name, "기본 판매가 그대로"]]);
    assert.deepEqual(Object.entries(INTERNAL_PRICE_GROUP_MALLS)
      .flatMap(([g, markets]) => markets.filter(m => m.mallKey === code).map(() => g)), [group]);
  }
});
