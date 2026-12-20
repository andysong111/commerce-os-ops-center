import { strFromU8, unzipSync } from "fflate";
import { parseSharedStrings, parseWorksheet } from "./shopling/historicalProductGroupXlsx";
import { sellerLookup } from "./inventoryStockMarketLabels";
import type { MarketView } from "./inventoryStockMarketStore";

// Same column contract as the seller review worker. Read just the selected files locally.
// File data is operator evidence, never added to the authoritative storefront observation.
export type SheetMatch = {
  status: string;
  conflict: boolean;
  barcode: string;
  code: string;
  mall: string;
  id: string;
  command: string;
  revision: number;
};
const check = (test: unknown, msg: string) => {
  if (!test) throw Error(msg);
};
const max = 8_000_000;
export function parseSellerSheet(bytes: Uint8Array) {
  check(bytes.length > 0 && bytes.length <= max, "8MB 이하 판매자 엑셀을 선택하세요.");
  let size = 0;
  const names = new Set<string>();
  const files = unzipSync(bytes, {
    filter(f) {
      size += f.originalSize;
      check(
        !names.has(f.name) &&
          names.size < 350 &&
          size <= 32_000_000 &&
          !/vbaProject|externalLinks|embeddings/i.test(f.name),
        "용량, 중복 또는 외부 참조 확인 필요",
      );
      names.add(f.name);
      return /^(xl\/worksheets\/sheet\d+|xl\/sharedStrings)\.xml$/.test(f.name);
    },
  });
  const sheets = Object.keys(files).filter((n) => n.startsWith("xl/worksheets/"));
  check(sheets.length === 1, "목록 시트가 하나인 원본 파일이 필요합니다.");
  const xml = strFromU8(files[sheets[0]]);
  check(!/<f(?:[\s/>])|<!DOCTYPE/i.test(xml), "수식이 포함된 자료는 대조하지 않습니다.");
  const records = parseWorksheet(xml.replace(/<c\b[^>]*\/>/gi, ""), parseSharedStrings(files));
  check(records.length >= 2 && records.length <= 100001, "목록 행 수 확인 필요");
  check(new Set(records.map((r) => r.row)).size === records.length, "중복 행 확인 필요");
  const [header, ...rows] = records;
  function column(label: string) {
    const f = header.cells.filter((t) => t.value === label);
    check(f.length === 1, "판매자 목록 열 확인 필요 · " + label);
    return f[0].col;
  }
  const gs = header.cells.some((t) => t.value === "GS상품코드"),
    lotte = header.cells.some(
      (t) => t.value === "거래처번호" && header.cells.some((v) => v.value === "판매자상품번호"),
    );
  const status = column("판매상태"),
    code = column(gs ? "GS상품코드" : lotte ? "판매자상품번호" : "상품번호"),
    account = gs ? -1 : column(lotte ? "거래처번호" : "ID"),
    mall = gs || lotte ? -1 : column("사이트"),
    partner = gs ? column("협력사상품코드") : -1;
  check(!gs || !lotte, "목록 형식이 모호합니다.");
  check(new Set(header.cells.map((c) => c.col)).size === header.cells.length, "헤더 중복");
  return rows.map((r) => {
    const cells = new Map(r.cells.map((c) => [c.col, c.value]));
    check(cells.size === r.cells.length, "중복 셀 확인 필요");
    return {
      mall: gs ? "GS SHOP" : lotte ? "롯데ON" : (cells.get(mall) ?? ""),
      account: gs ? "1053784" : (cells.get(account) ?? ""),
      code: cells.get(code) ?? "",
      status: cells.get(status) ?? "",
      partner: cells.get(partner),
    };
  });
}
async function joinKey(id: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
}
export async function compareSellerSheets(
  views: MarketView[],
  files: Pick<File, "size" | "lastModified" | "arrayBuffer">[],
  now = Date.now(),
) {
  check(
    files.length > 0 && files.length <= 8 && files.reduce((n, f) => n + f.size, 0) <= 16_000_000,
    "판매자 목록 최대 8개 · 총 16MB",
  );
  const wanted = views.flatMap((v) =>
    v.rows.flatMap((r) =>
      r.sellerMatch && r.code && r.id && !r.option && r.group !== "excluded" ? [{ v, r }] : [],
    ),
  );
  const scope = new Set(wanted.map(({ r }) => r.mall + "\n" + r.code));
  const bucket = new Map<string, { status: string; time: number; partner?: string }[]>();
  for (const file of files) {
    check(
      file.size <= max &&
        Number.isSafeInteger(file.lastModified) &&
        file.lastModified <= now + 60000 &&
        file.lastModified >= now - 86400000,
      "최근 24시간 이내 내려받은 원본을 선택하세요.",
    );
    for (const x of parseSellerSheet(new Uint8Array(await file.arrayBuffer()))) {
      if (!scope.has(x.mall + "\n" + x.code) || !x.account) continue;
      const key = sellerLookup(x.mall, x.account, x.code);
      if (bucket.has(key)) bucket.set(key, []);
      else bucket.set(key, [{ status: x.status, time: file.lastModified, partner: x.partner }]);
    }
  }
  const hits: SheetMatch[] = [];
  const targets = new Map<string, number>();
  for (const { r } of wanted) targets.set(r.sellerMatch!, 1 + (targets.get(r.sellerMatch!) ?? 0));
  for (const [raw, records] of bucket) {
    if (records.length !== 1) continue;
    const key = await joinKey(raw);
    if (targets.get(key) !== 1) continue;
    const { v, r } = wanted.find((x) => x.r.sellerMatch === key)!;
    const f = records[0];
    if (
      !(Date.parse(v.started_at) <= f.time) ||
      (r.sent && r.sent > f.time) ||
      (r.mall === "GS SHOP" && f.partner !== r.id)
    )
      continue;
    if (
      !["판매중", "품절", "일시품절", "판매중지", "판매종료", "판매중단", "단종", "판매대기"].includes(
        f.status,
      )
    )
      continue;
    const conflict = v.target === "SOLD_OUT" ? f.status === "판매중" : f.status !== "판매중";
    hits.push({
      status: f.status,
      conflict,
      barcode: v.barcode,
      code: r.code,
      mall: r.mall,
      id: r.id,
      command: v.id,
      revision: v.revision,
    });
  }
  return hits.sort((a, b) => Number(b.conflict) - Number(a.conflict));
}
