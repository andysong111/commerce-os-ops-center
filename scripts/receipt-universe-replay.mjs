// Offline replay against independently collected Shopling reads and the original receipt worksheet.
// All inputs stay on the operator's device. This process has no network or submission client.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { receiptUniverseHtml } from "./receipt-universe-report.mjs";
import {
  receiptCatalogHits,
  receiptCatalogIdentity,
  reconcileReceiptUniverse,
  receiptAuditReasons,
} from "../src/lib/receiptUniverseCore.ts";

const [
  folder,
  catalogFile,
  directFile,
  corrections,
  output,
  regressionFile,
  storefrontFile,
] = process.argv.slice(2);
if (!output)
  throw Error(
    "usage: node receipt-universe-replay.mjs audit-dir registered.json direct.json correction-dir output-dir",
  );
const read = (f) =>
  JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));
const snapshot = (n) => read(path.join(folder, n));
const check = (ok, why) => {
  if (!ok) throw Error(why);
};
const unique = (xs) => [...new Set(xs)];
const vouchers = snapshot("voucher-receipts.json"),
  worksheet = snapshot("monthly.json"),
  original = snapshot("full-data.json");
const retired = new Set(snapshot("all-wh5-keys.json"));
const registered = read(catalogFile),
  direct = read(directFile);
const codes = unique(vouchers.map((v) => v.b)),
  keys = direct.flatMap((b) => b.keys);
const voucher = snapshot("voucher-config.json");
check(
  voucher.stage?.fingerprint === voucher.posted?.fingerprint &&
    vouchers.every(
      (v) =>
        v.h === voucher.posted.fingerprint &&
        v.receipt === voucher.posted.receipt,
    ),
  "확정 입고전표 지문 불일치",
);
check(
  vouchers.every((v) => Number(v.qty) > 0 && v.receipt && v.h) &&
    codes.length === vouchers.length,
  "입고 전표 중복·수량 확인",
);
check(
  unique(keys).length === keys.length &&
    JSON.stringify(keys.slice().sort()) ===
      JSON.stringify(snapshot("keys.json").sort()),
  "상품번호 직접 대조 미완료",
);
const day = (d) => new Date(d).valueOf() / 86400000;
check(
  registered.intervals.length &&
    registered.intervals[0].start === "2000-01-01" &&
    registered.intervals.every(
      (r, i, a) =>
        day(r.end) >= day(r.start) &&
        (!i || day(r.start) === day(a[i - 1].end) + 1),
    ),
  "등록일 조회 구간 누락",
);
const variants = direct.flatMap((b) => b.variants);
const models = new Map();
for (const row of snapshot("master-models.json"))
  if (codes.includes(row.b) && row.model) {
    const model = row.model.toUpperCase();
    models.set(model, unique([...(models.get(model) ?? []), row.b]));
  }
const hits = receiptCatalogHits(codes, registered.rows, models),
  exact = receiptCatalogHits(codes, variants, models);
const identities = new Set(exact.map(receiptCatalogIdentity));
const planned = worksheet.items.flatMap((i) =>
  i.candidate.options.map((o) => ({
    barcode: o.barcode,
    goodsKey: i.goodsKey,
    optionId: o.optionId,
  })),
);
const issues = reconcileReceiptUniverse(codes, hits, planned);
const returned = new Set(variants.map((v) => v.goods_key));
for (const key of keys)
  if (!returned.has(key))
    issues.push({
      barcode: "",
      goodsKey: key,
      optionId: "",
      reason: "상품번호 직접 조회 원장 없음 · 삭제·이관 이력 확인",
    });
for (const h of hits)
  if (!identities.has(receiptCatalogIdentity(h)))
    issues.push({ ...h, reason: "상품번호 직접 재조회와 불일치" });
const oldIdentities = new Set(hits.map(receiptCatalogIdentity));
for (const h of exact)
  if (!oldIdentities.has(receiptCatalogIdentity(h)))
    issues.push({ ...h, reason: "등록일 전체 목록과 불일치" });
const links = direct.flatMap((d) => d.links),
  byId = new Map(links.map((r) => [r.id, r]));
check(byId.size === links.length, "동일한 연동번호가 여러 상품에 있습니다.");
const newReceipts = new Map();
for (const f of fs
  .readdirSync(corrections)
  .filter((f) => /^(?:(?:pair|consumer)-)?\d+\.json$/.test(f))) {
  const job = read(path.join(corrections, f));
  for (const [token, r] of Object.entries(job.receipts ?? {})) {
    const [stage, page] = token.split("|");
    const plan = job.plans?.[stage]?.find((p) => String(p.page) === page);
    if (
      !r.popup ||
      !r.result ||
      !r.at ||
      !Array.isArray(plan?.selected) ||
      !Array.isArray(r.rows)
    )
      continue;
    const ids = new Map(plan.selected.map((x) => [String(x.id), x]));
    if (
      !ids.size ||
      ids.size !== r.rows.length ||
      unique(r.rows.map((x) => x.id)).length !== ids.size ||
      r.rows.some((x) => !ids.has(x.id))
    )
      continue;
    for (const row of r.rows) {
      const item = ids.get(row.id);
      if (!["success", "failure"].includes(row.outcome)) continue;
      const key = [item.key, row.id, stage].join("|"),
        prev = newReceipts.get(key);
      if (!prev || Date.parse(prev.at) < Date.parse(r.at))
        newReceipts.set(key, {
          at: r.at,
          outcome: row.outcome,
          reason: row.reason || "",
        });
    }
  }
}
const readbacks = {};
for (const f of ["market-readback.json", "expanded-market-readback.json"])
  if (fs.existsSync(path.join(corrections, f))) {
    for (const [id, r] of Object.entries(read(path.join(corrections, f))))
      if (
        r.data?.valid &&
        (!readbacks[id] || Date.parse(r.time) >= Date.parse(readbacks[id].time))
      )
        readbacks[id] = r;
  }
const observations = original.rows.map((r) => {
  const link = byId.get(r.id);
  const same =
    link?.key === r.k &&
    link.account === r.acc &&
    link.mall === r.mk &&
    link.code === r.code;
  const receipt = (stage) =>
    same ? newReceipts.get([r.k, r.id, stage].join("|")) : null;
  const state = (v) =>
    v?.outcome === "success" ? "성공" : v?.outcome === "failure" ? "거절" : "";
  const parent = receipt("parent"),
    price = receipt("price");
  const option = [receipt("options"), receipt("pricedOptions")]
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const market = readbacks[r.id];
  const base =
    same &&
    market?.goods === r.k &&
    market?.account === r.acc &&
    market?.code === r.code &&
    market.receiptHash &&
    Date.parse(market.time) >= Date.parse(price?.at ?? r.webTime)
      ? market
      : null;
  const single =
    variants.filter((x) => x.goods_key === r.k).length === 1 &&
    r.opt === "단품";
  const reasons = receiptAuditReasons({
    retired: retired.has(r.k),
    fixed: r.fixed != null,
    multi: !single,
    parentReceipt: state(parent) || r.stockReceipt,
    priceReceipt: state(price) || r.sent,
    optionReceipt: state(option) || r.optReceipt,
    target: r.target,
    savedPrice: r.saved,
    marketPrice:
      base && single
        ? base.data.price
        : price && Date.parse(price.at) > Date.parse(r.webTime)
          ? null
          : r.web,
    cost: r.cost,
  });
  if (
    Number.isFinite(r.approved) &&
    Number.isFinite(r.saved) &&
    r.saved < r.approved
  )
    reasons.push("당시 저장가가 차시 승인 인상가 미만");
  if (r.shopState && r.shopState !== "판매중")
    reasons.push("기존 작업표의 마켓 판매상태 확인");
  if (!same) reasons.push("현재 계정 연동 변경·미확인");
  return [
    r.b,
    r.k,
    r.optionId,
    r.id,
    r.mall,
    r.acc,
    r.code,
    r.ws,
    r.stockReceipt,
    r.optReceipt,
    r.sent,
    r.cost,
    r.target,
    r.saved,
    r.savedAt,
    r.web,
    r.webTime,
    state(parent),
    state(option),
    state(price),
    price?.at,
    base?.data.price,
    base?.time,
    price?.reason,
    r.marketState,
    reasons.join(" / "),
  ];
});
const originals = new Set(original.rows.map((r) => r.id));
const linkDetails = links.map((l) => [
  l.key,
  l.id,
  l.mall,
  l.account,
  l.code,
  originals.has(l.id) ? "기존 계정 대조 행 있음" : "기존 계정 대조 행 없음",
  retired.has(l.key) ? "삭제 인계" : "",
]);
const headers = [
  "입고 B코드",
  "샵플링 상품번호",
  "옵션번호",
  "연동번호",
  "마켓",
  "계정",
  "마켓 상품번호",
  "11월 작업표",
  "기존 판매중 영수증",
  "기존 옵션 영수증",
  "기존 가격 영수증",
  "개당 입고원가",
  "정책가",
  "점검 당시 저장가",
  "저장가 조회시각",
  "점검 당시 마켓 옵션포함 가격",
  "마켓 조회시각",
  "후속 판매중 영수증",
  "후속 옵션 영수증",
  "후속 가격 영수증",
  "후속 가격 송신시각",
  "후속 확인 마켓 기본가",
  "후속 마켓 기본가 조회시각",
  "후속 가격 거절사유",
  "점검 당시 마켓 상태",
  "검증 내용",
];
const csv = (file, rows) =>
  fs.writeFileSync(
    path.join(output, file),
    "\uFEFF" +
      rows
        .map((row) =>
          row
            .map((c) => {
              const text = String(c ?? "");
              return (
                '"' +
                (
                  (typeof c === "string" && /^\s*[=+@-]/.test(text)
                    ? "'"
                    : "") + text
                ).replaceAll('"', '""') +
                '"'
              );
            })
            .join(","),
        )
        .join("\r\n"),
  );
fs.mkdirSync(output, { recursive: true });
csv("계정별-가격-판매중-대조.csv", [headers, ...observations]);
csv("현재-샵플링-연동.csv", [
  [
    "샵플링 상품번호",
    "연동번호",
    "마켓",
    "계정",
    "마켓 상품번호",
    "이전 점검 범위",
    "도매5",
  ],
  ...linkDetails,
]);
csv("입고전표-상품연결-차이.csv", [
  ["B코드", "상품번호", "옵션번호", "확인 항목"],
  ...issues.map((i) => [i.barcode, i.goodsKey, i.optionId, i.reason]),
]);
const stats = {
  voucherCodes: codes.length,
  receivedUnits: vouchers.reduce((n, v) => n + Number(v.qty), 0),
  intervals: registered.intervals.length,
  first: registered.intervals[0].start,
  last: registered.intervals.at(-1).end,
  catalogGoods: unique(registered.rows.map((r) => r.goods_key)).length,
  directGoods: keys.length,
  liveLinks: links.length,
  historyRows: observations.length,
  liveLinksWithoutHistory: linkDetails.filter(
    (x) => x[5] === "기존 계정 대조 행 없음",
  ).length,
  worksheetsMissing: unique(
    issues
      .filter((i) => i.reason === "가격 후보에서 상품·옵션 누락")
      .map((i) => i.goodsKey),
  ).length,
  allCodesInHistory: codes.every((code) =>
    original.rows.some((r) => r.b === code),
  ),
  originalPriceMissing: unique(
    original.rows.filter((r) => r.sent === "기록 없음").map((r) => r.k),
  ).length,
  parentEvidenceKeys: unique(
    original.rows.filter((r) => r.stockReceipt === "기록 없음").map((r) => r.k),
  ).length,
  correctionMatched: unique(observations.filter((r) => r[19]).map((r) => r[1]))
    .length,
  baseReadbacks: unique(
    observations.filter((r) => r[21] != null).map((r) => r[3]),
  ).length,
  sendCount: 0,
};
const inspected = regressionFile ? read(regressionFile) : null;
const example = inspected
  ? observations.filter(
      (r) => r[1] === inspected.goods && r[6] === inspected.marketCode,
    )
  : [];
stats.returnedGoods = returned.size;
const knownGaps = original.rows
  .map((r, i) => ({ r, i }))
  .filter(
    ({ r }) => r.shopState === "판매중" && r.incGap != null && r.incGap < 0,
  );
const detected = knownGaps.filter(({ i }) =>
  observations[i][25].includes("당시 저장가가 차시 승인 인상가 미만"),
);
stats.knownIncreaseCases = unique(knownGaps.map(({ r }) => r.k)).length;
stats.detectedIncreaseCases = unique(detected.map(({ r }) => r.k)).length;
check(
  stats.knownIncreaseCases === original.stats.increaseBelow.k &&
    detected.length === knownGaps.length,
  "당시 가격 인상 누락 재현 실패",
);
if (inspected)
  check(
    example.length === inspected.count &&
      example.every(
        (r) =>
          r[11] === inspected.cost &&
          r[13] === inspected.saved &&
          r[15] === inspected.displayed &&
          r[10] === inspected.priceEvidence,
      ) &&
      issues.some((i) => i.goodsKey === inspected.goods),
    "운영 회귀 사례 검증 실패",
  );
check(stats.allCodesInHistory, "입고 B코드의 점검 행 누락");
if (storefrontFile) {
  const current = read(storefrontFile);
  const prices = current.map((o) => [
    o.link.key,
    o.link.id,
    o.link.account,
    o.link.code,
    o.checkedAt,
    o.state,
    o.reason,
    o.base,
    o.pack,
    o.onSale,
    o.stock,
    JSON.stringify(o.options ?? []),
  ]);
  csv("도매꾹-현재-구매가-조회.csv", [
    [
      "상품번호",
      "연동번호",
      "계정",
      "마켓 상품번호",
      "조회시각",
      "조회상태",
      "사유",
      "현재 기본가",
      "판매단위",
      "판매중·재고있음",
      "재고",
      "옵션별 추가금·구매가능",
    ],
    ...prices,
  ]);
  stats.storefrontReads = current.length;
  stats.storefrontObserved = current.filter(
    (o) => o.state === "observed",
  ).length;
}
const files = [
  catalogFile,
  directFile,
  path.join(folder, "voucher-receipts.json"),
  path.join(folder, "monthly.json"),
  path.join(folder, "full-data.json"),
  ...(regressionFile ? [regressionFile] : []),
  ...(storefrontFile ? [storefrontFile] : []),
];
const report = {
  stats,
  example,
  sourceHashes: Object.fromEntries(
    files.map((file) => [
      path.basename(file),
      createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
    ]),
  ),
};
fs.writeFileSync(
  path.join(output, "검증기록.json"),
  JSON.stringify(report, null, 2),
);
fs.writeFileSync(
  path.join(output, "11월-실입고-대조-테스트.html"),
  receiptUniverseHtml(stats, observations, issues, linkDetails),
);
console.log(JSON.stringify(stats));
