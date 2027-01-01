import assert from "node:assert/strict";
import { test } from "node:test";
import { composeFreshKeywordElonMallTitles } from "../src/lib/keywordEngineElonFreshMallTitleComposerV11.ts";
import { PRODUCT_GROUP_MARKET_REGISTRY as markets, hasCurrentMallTitleTargets } from "../src/lib/productGroupMarketRegistry.ts";

const wordSet = title => title.normalize("NFKC").toLowerCase().split(/\s+/).sort().join("|");
const keywords = "빨래건조대 우산형건조대 3단빨래건조대 실내건조대 빨래걸이 세탁건조대 3단건조대 실내빨래건조대 우산형빨래건조대 수건건조대 베란다건조대 옷건조대".split(" ");
const sample = {
  markets, finalKeywords: keywords, titleExpansionPool: [],
  modelName: "우산형 빨래건조대",
  context: { modelNumber: "FIXTURE", productName: "우산형 3단 빨래건조대", category: "생활>세탁용품", optionText: "단품" },
  variationSeed: "seo-regression-001",
};

test("12개 검증어로 30개 마켓의 단순 어순 중복 없이 필수어와 계정 보존", () => {
  const { rows } = composeFreshKeywordElonMallTitles(sample);
  assert.ok(hasCurrentMallTitleTargets(rows));
  assert.equal(new Set(rows.map(row => wordSet(row.title))).size, markets.length);
  const used = new Set(rows.flatMap(row => row.keywordMaterials));
  assert.deepEqual(used, new Set(keywords));
  for (const row of rows) assert.equal(Buffer.byteLength(row.title), row.byteLength);
});

test("물갈이 시 과거 어순만 바꾼 제목을 피하고 필수 키워드 제약을 유지한다", () => {
  const required = { ...sample, requiredTitleKeywords: [keywords[0]], variationSeed: "another-run" };
  const old = composeFreshKeywordElonMallTitles(required).rows[0].title;
  const next = composeFreshKeywordElonMallTitles({
    ...required, excludedTitles: [old.split(" ").reverse().join(" ")],
  });
  assert.ok(next.rows.every(row => row.title.includes(keywords[0])));
  assert.ok(next.rows.every(row => wordSet(row.title) !== wordSet(old)));
  assert.ok(hasCurrentMallTitleTargets(next.rows));
});

test("ten verified terms cover thirty distinct word sets without adding material", () => {
  const terms = "신발세탁망 운동화세탁망 신발빨래망 운동화빨래망 빨래망 2칸신발세탁망 고밀도융신발세탁망 신발세탁기망 신발세탁주머니 운동화세탁주머니".split(" ");
  const { rows } = composeFreshKeywordElonMallTitles({
    ...sample, finalKeywords: terms, modelName: "신발세탁망",
    context: { ...sample.context, productName: "신발 한켤레 세탁망", optionText: "색상 랜덤" },
  });
  assert.ok(hasCurrentMallTitleTargets(rows));
  assert.equal(new Set(rows.map(row => wordSet(row.title))).size, markets.length);
  assert.deepEqual(new Set(rows.flatMap(row => row.keywordMaterials)), new Set(terms));
  assert.deepEqual(new Set(rows.flatMap(row => row.title.split(/\s+/))), new Set(terms));
  for (const row of rows) assert.equal(Buffer.byteLength(row.title), row.byteLength);
});
