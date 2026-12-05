import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
export type MappingTarget = {
  link: {
    id: string;
    key: string;
    mall: string;
    account: string;
    code: string;
  };
  clone: string;
  sourceCode: string;
};
export function replaceMappingKeys(
  bytes: Uint8Array,
  items: MappingTarget[],
  parse: (xml: string) => Document,
) {
  if (!items.length || bytes.byteLength > 4_000_000)
    throw Error("도매꾹 대상 원본 엑셀을 선택하세요.");
  let total = 0;
  const entries = unzipSync(bytes, {
    filter: (f) => {
      total += f.originalSize;
      if (
        total > 16_000_000 ||
        /vbaProject|externalLinks|embeddings/i.test(f.name)
      )
        throw Error("샵플링 원본 엑셀만 사용할 수 있습니다.");
      return true;
    },
  });
  const sheets = Object.keys(entries).filter((k) =>
    /^xl\/worksheets\/sheet\d+\.xml$/.test(k),
  );
  if (sheets.length !== 1 || !entries["xl/sharedStrings.xml"])
    throw Error("A25에서 선택한 행을 EXCEL 저장한 수정용 원본이 필요합니다.");
  const texts = Array.from(
    parse(strFromU8(entries["xl/sharedStrings.xml"])).getElementsByTagName(
      "si",
    ),
    (s) => s.textContent ?? "",
  );
  const xml = strFromU8(entries[sheets[0]]);
  const doc = parse(xml);
  const rows = Array.from(doc.getElementsByTagName("row"));
  const cell = (r: Element, col: string) => {
    const cells = Array.from(r.getElementsByTagName("c")).filter(
      (c) => c.getAttribute("r") === col + r.getAttribute("r"),
    );
    if (cells.length !== 1) throw Error("엑셀 열 또는 행 중복");
    const c = cells[0],
      v = c.getElementsByTagName("v")[0]?.textContent ?? "";
    return c.getAttribute("t") === "s" ? texts[Number(v)] : v;
  };
  if (
    rows.length < 2 ||
    rows.length > items.length + 1 ||
    !cell(rows[0], "A").startsWith("연동코드") ||
    !cell(rows[0], "F").startsWith("샵플링상품코드") ||
    !cell(rows[0], "S").startsWith("쇼핑몰자사상품코드")
  )
    throw Error("A25 수정용 양식과 대상 행 수를 확인하세요.");
  const seen = new Set<string>();
  let body = xml;
  for (const r of rows.slice(1)) {
    const id = cell(r, "A"),
      a = items.find((x) => x.link.id === id),
      n = r.getAttribute("r");
    if (
      !a ||
      seen.has(id) ||
      !/^[1-9]\d*$/.test(n ?? "") ||
      !/^\d{5,9}$/.test(a.clone) ||
      a.clone === a.link.key ||
      cell(r, "B") !== a.link.mall ||
      cell(r, "C") !== a.link.account ||
      cell(r, "E") !== a.link.code ||
      cell(r, "F") !== a.link.key ||
      cell(r, "R") !== a.sourceCode ||
      doc.getElementsByTagName("f").length
    )
      throw Error(
        "계정·연동번호·마켓 상품번호·원본 상품코드가 분리 대상과 다릅니다.",
      );
    const re = new RegExp(
      '(<c\\b[^>]*\\br="F' + n + '"[^>]*>)(<v>\\d+</v>)(</c>)',
      "g",
    );
    if ([...body.matchAll(re)].length !== 1)
      throw Error("수정할 F열을 특정할 수 없습니다.");
    body = body.replace(re, (_, open: string, _value: string, close: string) =>
      /\bt="s"/.test(open)
        ? open.replace(/\bt="s"/, 't="inlineStr"') +
          "<is><t>" +
          a.clone +
          "</t></is>" +
          close
        : open + "<v>" + a.clone + "</v>" + close,
    );
    seen.add(id);
  }
  entries[sheets[0]] = strToU8(body);
  return { bytes: zipSync(entries), count: seen.size };
}
