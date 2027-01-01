import {
  composeKeywordElonSafeMallTitles,
  type KeywordElonMallTitleFactContext,
  type KeywordElonMallTitleSafeComposerResult,
} from "./keywordEngineElonMallTitleSafeComposer.ts";
import { rebalanceKeywordElonMallTitleDiversityV8 } from "./keywordEngineElonMallTitleDiversityV8.ts";
import { rebalanceKeywordElonSameMallTitleDiversityV9 } from "./keywordEngineElonSameMallTitleDiversityV9.ts";
import { composeKeywordElonIntentPortfolioV7 } from "./keywordEngineElonMallTitleIntentPortfolioV7.ts";
import {
  KEYWORD_ELON_SEO_SEARCH_TERM_BYTE_LIMIT,
  keywordElonSeoCanonical,
  keywordElonSeoUtf8Bytes,
  type KeywordElonSeoMarket,
} from "./keywordEngineElonLabSeoOutput.ts";
import type { KeywordElonTitleExpansionMaterial } from "./keywordEngineElonTitleExpansion.ts";
import {
  mergeSeoRequiredTitleKeywords,
  normalizeSeoRequiredKeywords,
  seoTwoRequiredTitleCoverage,
} from "./seoRequiredKeywords.ts";

function text(value: unknown) {
  return String(value ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
}

function canonical(value: unknown) {
  return text(value).replace(/\s+/g, "").toLowerCase();
}

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function rotate<T>(values: T[], offset: number) {
  if (!values.length) return values;
  const normalized = ((offset % values.length) + values.length) % values.length;
  return [...values.slice(normalized), ...values.slice(0, normalized)];
}

function tokenSet(value: string) {
  return new Set(
    text(value)
      .split(/\s+/)
      .map(canonical)
      .filter(Boolean),
  );
}

function jaccard(left: string, right: string) {
  const a = tokenSet(left);
  const b = tokenSet(right);
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  const union = new Set([...a, ...b]).size;
  return union ? intersection / union : 0;
}

function freshnessScore(
  result: KeywordElonMallTitleSafeComposerResult,
  excludedTitles: string[],
) {
  if (!excludedTitles.length) return 0;
  const excludedCanonical = new Set(excludedTitles.map(canonical).filter(Boolean));
  let exact = 0;
  let reorderOnly = 0;
  let similarity = 0;
  for (const row of result.rows) {
    const rowCanonical = canonical(row.title);
    if (excludedCanonical.has(rowCanonical)) exact += 1;
    let maxSimilarity = 0;
    for (const previous of excludedTitles) {
      maxSimilarity = Math.max(maxSimilarity, jaccard(row.title, previous));
      if (maxSimilarity >= 1) break;
    }
    if (maxSimilarity >= 0.999 && !excludedCanonical.has(rowCanonical)) reorderOnly += 1;
    similarity += maxSimilarity;
  }
  return exact * 100_000 + reorderOnly * 20_000 + similarity * 100;
}

/** Prefer different word sets even after excluding exact titles. */
export function preservesKeywordElonHistoricalFreshness(
  current: KeywordElonMallTitleSafeComposerResult,
  proposed: KeywordElonMallTitleSafeComposerResult,
  excludedTitles: string[],
) {
  if (!excludedTitles.length) return true;
  const excluded = new Set(excludedTitles.map(canonical).filter(Boolean));
  const exactCount = (result: KeywordElonMallTitleSafeComposerResult) =>
    result.rows.filter(row => excluded.has(canonical(row.title))).length;
  // Never sacrifice already-achieved full-title non-reuse for a later local
  // mall rebalance. Limited material is still usable: equal reuse is allowed.
  return exactCount(proposed) <= exactCount(current) &&
    freshnessScore(proposed, excludedTitles) <= freshnessScore(current, excludedTitles) + 0.001;
}

function safeWarning(value: unknown) {
  return text(value).replace(/[\r\n]+/g, " ").slice(0, 300);
}

function verifiedModelFragments(modelName: string) {
  const normalized = text(modelName);
  const modelKey = keywordElonSeoCanonical(normalized);
  if (!modelKey || modelKey.includes("상품명확인필요")) return [];

  const words = normalized.split(/\s+/).filter(Boolean);
  const phrases: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const phrase = text(value);
    const key = keywordElonSeoCanonical(phrase);
    const bytes = keywordElonSeoUtf8Bytes(phrase);
    if (
      !key ||
      key.length < 2 ||
      seen.has(key) ||
      bytes > KEYWORD_ELON_SEO_SEARCH_TERM_BYTE_LIMIT
    ) {
      return;
    }
    seen.add(key);
    phrases.push(phrase);
  };

  add(normalized);
  const maxWindow = Math.min(3, words.length);
  for (let width = maxWindow; width >= 2; width -= 1) {
    for (let start = 0; start + width <= words.length; start += 1) {
      add(words.slice(start, start + width).join(" "));
    }
  }
  for (const word of words) {
    if (keywordElonSeoUtf8Bytes(word) >= 6) add(word);
  }
  return phrases.slice(0, 8);
}

function buildSparseModelSupports(input: {
  finals: string[];
  expansion: KeywordElonTitleExpansionMaterial[];
  modelName: string;
}) {
  if (input.finals.length > 7) return [];
  const used = new Set(
    [
      ...input.finals,
      ...input.expansion.map((row) => row.keyword),
    ]
      .map(keywordElonSeoCanonical)
      .filter(Boolean),
  );

  const supports: KeywordElonTitleExpansionMaterial[] = [];
  for (const keyword of verifiedModelFragments(input.modelName)) {
    const key = keywordElonSeoCanonical(keyword);
    if (!key || used.has(key)) continue;
    used.add(key);
    supports.push({
      keyword,
      intentClass: "core_synonym",
      categoryAligned: true,
      categoryMatch: 100,
      relevance: 100,
      shoppingIntent: 90,
      specificity: 95,
      qualityScore: 90,
      competitionOpportunity: 50,
      totalSearch: null,
      expansionScore: Math.max(88, 96 - supports.length),
    });
  }
  return supports;
}

// Reuse only rows already validated for this exact account. Permuting words
// or changing a common spelling does not give a shop a different title.
function portfolioWords(value: string) {
  return text(value).toLowerCase().replaceAll("브러쉬", "브러시").split(/\s+/).sort().join("|");
}

function diversifyRepeatedRows(
  selected: KeywordElonMallTitleSafeComposerResult,
  attempts: KeywordElonMallTitleSafeComposerResult[],
  history: string[],
  finals: string[],
  required: string[],
) {
  const rows = [...selected.rows];
  const previous = new Set(history.map(portfolioWords));
  const previousExact = new Set(history.map(canonical));
  const coverage = seoTwoRequiredTitleCoverage(required, rows);
  const keys = finals.map(keywordElonSeoCanonical);
  const conflicts = (title: string, others: typeof rows) => {
    const words = portfolioWords(title);
    return previous.has(words) || previousExact.has(canonical(title)) ||
      others.some(other => portfolioWords(other.title) === words || canonical(other.title) === canonical(title));
  };
  let changed = 0;
  for (let i = 0; i < rows.length; i++) {
    const current = rows[i];
    const others = rows.filter((_, index) => index !== i);
    if (!conflicts(current.title, others)) continue;
    const covered = new Set(others.flatMap(row => row.keywordMaterials.map(keywordElonSeoCanonical)));
    const needed = keys.filter(key => !covered.has(key));
    const peers = others.filter(row => row.mallKey === current.mallKey);
    const overlap = (title: string, pool: typeof rows) =>
      Math.max(0, ...pool.map(row => jaccard(row.title, title)));
    const peerLimit = overlap(current.title, peers);
    const tried = new Set<string>();
    let best = current;
    let score = Infinity;
    for (const attempt of attempts) {
      const row = attempt.rows[i];
      if (!row || row.mallKey !== current.mallKey || row.productGroup !== current.productGroup ||
          row.accountIdLabel !== current.accountIdLabel || tried.has(row.title)) continue;
      tried.add(row.title);
      if (conflicts(row.title, others)) continue;
      const materials = row.keywordMaterials.map(keywordElonSeoCanonical);
      if (needed.some(key => !materials.includes(key))) continue;
      if (seoTwoRequiredTitleCoverage(required, [...others, row]) < coverage) continue;
      const sameMall = overlap(row.title, peers);
      // Prefer a different word set over a historical duplicate, but never
      // introduce a new near-duplicate within the same marketplace.
      if (sameMall > peerLimit && sameMall >= 0.8) continue;
      const penalty = sameMall * 2 + overlap(row.title, others);
      if (penalty < score) {
        best = row;
        score = penalty;
      }
    }
    if (best !== current) {
      rows[i] = best;
      changed++;
    }
  }
  if (!changed) return selected;
  return {
    ...selected, rows,
    uniqueTitleCount: new Set(rows.map(row => canonical(row.title))).size,
    nearDuplicateCount: rows.filter((row, i) =>
      rows.slice(0, i).some(other => jaccard(row.title, other.title) >= 0.8)).length,
    warnings: [...selected.warnings, "SEO_RUN_DISTINCT_WORD_REPLACEMENTS:" + changed],
  };
}

export function composeFreshKeywordElonMallTitles(input: {
  markets: KeywordElonSeoMarket[];
  finalKeywords: string[];
  requiredTitleKeywords?: string[];
  titleExpansionPool?: KeywordElonTitleExpansionMaterial[];
  modelName: string;
  context: KeywordElonMallTitleFactContext;
  blockedTerms?: string[];
  excludedTitles?: string[];
  variationSeed?: string;
}): KeywordElonMallTitleSafeComposerResult {
  const requiredTitleKeywords = normalizeSeoRequiredKeywords({
    titleKeywords: input.requiredTitleKeywords,
  }).titleKeywords;
  const finals = mergeSeoRequiredTitleKeywords(
    requiredTitleKeywords,
    input.finalKeywords,
    12,
  );
  const baseExpansion = [...(input.titleExpansionPool ?? [])];
  const sparseModelSupports = buildSparseModelSupports({
    finals,
    expansion: baseExpansion,
    modelName: input.modelName,
  });
  const expansion = sparseModelSupports.length
    ? [...sparseModelSupports, ...baseExpansion]
    : baseExpansion;
  const excludedTitles = [
    ...new Set((input.excludedTitles ?? []).map(text).filter(Boolean)),
  ].slice(0, 1200);
  const excludedTitleKeys = new Set(excludedTitles.map(keywordElonSeoCanonical).filter(Boolean));
  const deterministicSeed =
    input.variationSeed ||
    `${input.context.modelNumber ?? ""}:${input.modelName}:${finals.join("|")}`;
  const seed = stableHash(deterministicSeed);
  const attempts = Math.min(
    18,
    Math.max(8, finals.length + Math.min(expansion.length, 8)),
  );
  const attemptResults: KeywordElonMallTitleSafeComposerResult[] = [];
  let best: KeywordElonMallTitleSafeComposerResult | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestCoverage = 0;
  let bestAttempt = 0;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    // A stride of three explores just four offsets for twelve keywords.
    const stride = finals.length % 3 === 0 ? 1 : 3;
    const finalOffset = finals.length ? (seed + attempt * stride) % finals.length : 0;
    const expansionOffset = expansion.length
      ? (seed * 7 + attempt * (expansion.length % 5 === 0 ? 1 : 5)) % expansion.length
      : 0;
    const result = composeKeywordElonSafeMallTitles({
      markets: input.markets,
      finalKeywords: rotate(finals, finalOffset),
      excludedTitleKeys,
      requiredTitleKeywords,
      titleExpansionPool: rotate(expansion, expansionOffset),
      modelName: input.modelName,
      context: input.context,
      blockedTerms: input.blockedTerms,
    });
    attemptResults.push(result);
    const score = freshnessScore(result, excludedTitles);
    const coverage = seoTwoRequiredTitleCoverage(requiredTitleKeywords, result.rows);
    if (score < bestScore || (score === bestScore && coverage > bestCoverage)) {
      best = result;
      bestScore = score;
      bestCoverage = coverage;
      bestAttempt = attempt;
    }
  }

  if (!best) throw new Error("SEO 회차 상품명 후보를 만들지 못했습니다.");

  let selected = best;
  const retainedPreference = (proposed: KeywordElonMallTitleSafeComposerResult) => {
    if (!preservesKeywordElonHistoricalFreshness(selected, proposed, excludedTitles)) {
      return "kept_history_preference";
    }
    if (
      seoTwoRequiredTitleCoverage(requiredTitleKeywords, proposed.rows) <
      seoTwoRequiredTitleCoverage(requiredTitleKeywords, selected.rows)
    ) {
      return "kept_required_title_coverage";
    }
    return null;
  };
  let portfolioWarning = "SEO_RUN_INTENT_PORTFOLIO_V7:enabled";
  try {
    const proposed = composeKeywordElonIntentPortfolioV7({
      attempts: attemptResults,
      finalKeywords: finals,
      expansionPool: expansion,
      excludedTitles,
    });
    const reason = retainedPreference(proposed);
    if (reason) portfolioWarning = `SEO_RUN_INTENT_PORTFOLIO_V7:${reason}`;
    else selected = proposed;
  } catch (error) {
    portfolioWarning = `SEO_RUN_INTENT_PORTFOLIO_V7_FALLBACK:${safeWarning(
      error instanceof Error ? error.message : error,
    )}`;
  }

  let diversityWarning = "SEO_RUN_MALL_TITLE_DIVERSITY_V8:enabled";
  try {
    const proposed = rebalanceKeywordElonMallTitleDiversityV8({
      attempts: attemptResults,
      selected,
      finalKeywords: finals,
      excludedTitles,
    });
    const reason = retainedPreference(proposed);
    if (reason) diversityWarning = `SEO_RUN_MALL_TITLE_DIVERSITY_V8:${reason}`;
    else selected = proposed;
  } catch (error) {
    diversityWarning = `SEO_RUN_MALL_TITLE_DIVERSITY_V8_FALLBACK:${safeWarning(
      error instanceof Error ? error.message : error,
    )}`;
  }

  let sameMallDiversityWarning = "SEO_RUN_SAME_MALL_DIVERSITY_V9:enabled";
  try {
    const proposed = rebalanceKeywordElonSameMallTitleDiversityV9({
      attempts: attemptResults,
      selected,
      finalKeywords: finals,
    });
    const reason = retainedPreference(proposed);
    if (reason) sameMallDiversityWarning = `SEO_RUN_SAME_MALL_DIVERSITY_V9:${reason}`;
    else selected = proposed;
  } catch (error) {
    sameMallDiversityWarning = `SEO_RUN_SAME_MALL_DIVERSITY_V9_FALLBACK:${safeWarning(
      error instanceof Error ? error.message : error,
    )}`;
  }

  selected = diversifyRepeatedRows(selected, attemptResults, excludedTitles, finals, requiredTitleKeywords);

  // Full rotations can keep yielding the same bags of words. Try shorter
  // subsets locally, retaining the same account, coverage and overlap checks.
  const repeated = () => selected.rows.length - new Set(selected.rows.map(row => portfolioWords(row.title))).size;
  if (finals.length >= 8 && repeated()) {
    const verified = new Set(finals);
    const subset = [...finals];
    let state = seed;
    for (let pass = 0; pass < 12 && repeated(); pass++) {
      for (let i = subset.length - 1; i > 0; i--) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const index = state % (i + 1);
        [subset[i], subset[index]] = [subset[index], subset[i]];
      }
      const slice = subset.slice(0, 6 + pass % (finals.length - 6));
      if (requiredTitleKeywords.some(term => !slice.includes(term))) continue;
      let candidate: KeywordElonMallTitleSafeComposerResult;
      try {
        candidate = composeKeywordElonSafeMallTitles({
          markets: input.markets, finalKeywords: slice, requiredTitleKeywords, excludedTitleKeys,
          modelName: input.modelName, context: input.context, blockedTerms: input.blockedTerms,
        });
      } catch {
        // A reduced vocabulary may not satisfy a market's constraints.
        continue;
      }
      if (candidate.rows.some(row => row.title.split(/\s+/).some(term => !verified.has(term)))) continue;
      selected = diversifyRepeatedRows(selected, [candidate], excludedTitles, finals, requiredTitleKeywords);
    }
  }

  // Recheck after all portfolio and same-mall replacements.
  const titleKeys = selected.rows.map(row => keywordElonSeoCanonical(row.title));
  const exactReuse = titleKeys.filter(key => excludedTitleKeys.has(key)).length;
  if (exactReuse || new Set(titleKeys).size !== titleKeys.length) {
    throw new Error("이전 상품명 또는 이번 회차의 다른 상품명과 중복되었습니다.");
  }
  let reorderOnly = 0;
  for (const row of selected.rows) {
    if (excludedTitles.some(previous => jaccard(row.title, previous) >= 0.999)) {
      reorderOnly += 1;
    }
  }

  return {
    ...selected,
    warnings: [
      ...selected.warnings,
      ...(sparseModelSupports.length
        ? [
            `SEO_RUN_SPARSE_TITLE_MODEL_SUPPORTS:${sparseModelSupports.length}:${sparseModelSupports
              .map((row) => row.keyword)
              .join("|")}`,
          ]
        : []),
      portfolioWarning,
      diversityWarning,
      sameMallDiversityWarning,
      `SEO_RUN_FRESH_VARIATION_ATTEMPT:${bestAttempt + 1}/${attempts}`,
      `SEO_RUN_FRESH_VARIATION_ATTEMPT_POOL:${attemptResults.length}`,
      `SEO_RUN_EXCLUDED_TITLE_COUNT:${excludedTitles.length}`,
      `SEO_RUN_EXACT_TITLE_REUSE:${exactReuse}`,
      "SEO_RUN_BATCH_WORD_SET_REUSE:" + repeated(),
      `SEO_RUN_REORDER_ONLY_REUSE:${reorderOnly}`,
      `SEO_RUN_REQUIRED_TITLE_KEYWORDS:${requiredTitleKeywords.length}`,
    ],
  };
}
