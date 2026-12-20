import {
  readReceiptStorefront,
  type StorefrontLink as Link,
  type StorefrontObservation as Result,
} from "./receiptMarketObservation";
import { marketProductUrl, publicOfferObservation, readPublicOffer } from "./receiptUniverseMarketOffer";
import { readSupplierStatus } from "./inventoryStockMarketSupplier";

export function stockListingUrl(l: Link) {
  if (l.mall === "SMALL_00071" && /^OH0[1-9]\d{5,8}$/.test(l.code))
    return "https://www.wholesaledepot.co.kr/goods/" + l.code.slice(3);
  if (l.mall === "SMALL_00165" && /^\d{7,16}$/.test(l.code))
    return "https://sellingkok.com/products?q=" + l.code;
  return marketProductUrl(l);
}
const miss = (link: Link, reason: string, holdMarket = false): Result => ({
  link,
  checkedAt: new Date().toISOString(),
  state: "unavailable",
  reason,
  holdMarket,
});
function page(html: string) {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/\s+/g, " ");
  const body = clean
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    clean,
    body,
    blocked:
      /보안 확인 수행 중|접근이 제한|비정상적인 접근|checking your browser|captcha challenge|access denied|just a moment|보안문자 확인/i.test(
        body.slice(0, 1600),
      ),
  };
}
const only = (s: string, re: RegExp) => {
  const hits = [...s.matchAll(re)];
  return hits.length === 1 ? hits[0] : undefined;
};
function attr(tag: string, key: string) {
  return only(tag, new RegExp("\\s" + key + "\\s*=\\s*([\"'])([^\"']*)\\1", "gi"))?.[2];
}
export function stockListingPage(l: Link, html: string, address: string, checkedAt: string): Result {
  const { clean, body, blocked } = page(html),
    c = l.code;
  const base: Result = { link: l, checkedAt, state: "unavailable" };
  // Source is the exact listing from the linkage. A site-specific label is useful for triage,
  // but cannot certify account ownership on its own.
  const hint = (listing: Result["listing"], reason: string): Result => ({ ...base, listing, reason });
  if (blocked) return { ...base, holdMarket: true, reason: "판매글 접근 제한" };
  if (!c || address !== stockListingUrl(l)) return hint(undefined, "판매글 주소 변경 · 상품번호 확인 필요");
  switch (l.mall) {
    case "SMALL_00071": {
      const m = only(
        body,
        /상품코드\s*:\s*(OH\d+)\s+판매가격\s+품절\s+포인트.{0,32}?판매업체 코드\s+(VH\d+)\b/g,
      );
      if (m?.[1] === c) return { ...hint("sold", "도매창고 상품번호 일치 · 판매가격 품절"), supplier: m[2] };
      break;
    }
    case "SMALL_00180": {
      const m = only(body, /상품코드\s+(AZ\d+)\s+공급사코드\s+(\d+)\b/g);
      const img = only(clean, /<img\b[^>]{0,600}\ssrc=["']\/img\/soldout_330\.png["'][^>]{0,160}>/gi);
      if (m?.[1] === c && img && !/display\s*:\s*none|visibility\s*:\s*hidden|\shidden\b/i.test(img[0])) {
        const after = clean.slice(img.index! + img[0].length).trimStart();
        if (/^<div class=["']ProductPrice["']/.test(after) && after.slice(0, 240).includes(">" + c + "<"))
          return { ...hint("sold", "도매아토즈 상품코드 옆 대표사진 SOLD 배지"), supplier: m[2] };
      }
      break;
    }
    case "SMALL_00107": {
      const m = only(body, /상품코드\s+([A-Z0-9]+)\s+SOLD OUT\s+대표이미지/g);
      if (m?.[1] === c && body.includes("품절된 상품입니다"))
        return hint("sold", "오너클랜 상품코드 옆 SOLD OUT · 본상품 품절 안내");
      break;
    }
    case "SMALL_00179": {
      if (
        html.length < 500 &&
        /^\s*<script\b[^>]*>\s*var msg\s*=\s*['"]판매중인 상품이 아닙니다\.['"]/.test(html)
      )
        return hint("ended", "투비즈온 해당 주소에서 판매 중인 상품이 아니라는 안내 · 종료 사유 미확인");
      const m = only(body, /상품번호\s*:\s*(DS\d+)\s+판매사 코드\s*:\s*(VC\d+)\b/g);
      if (m?.[1] === c && /총 상품금액\s+회원전용\s+품절된 상품\s*입니다\.?\s+상품문의/.test(body))
        return { ...hint("sold", "투비즈온 상품번호 일치 · 구매 영역 품절"), supplier: m[2] };
      break;
    }
    case "SMALL_00168": {
      const m = only(body, /상품번호\s*:\s*(\d+)\s+확대 보기/g);
      if (m?.[1] === c && /총 상품금액\s+[\d,.]+\s*(?:&#x20a9;|₩|원)\s*품절 판매수량\s+\d/.test(body))
        return hint("sold", "인큐텐 상품번호 일치 · 총 상품금액 아래 품절");
      break;
    }
    case "SMALL_00165": {
      const input = only(clean, /<input\b[^>]{0,600}placeholder="종합검색 \([^"]*상품코드\)"[^>]{0,600}>/g);
      if (input && attr(input[0], "value") === c && /총\s*0\s*개\s+조건에 맞는 상품이 없습니다/.test(body))
        return hint("missing", "셀링콕 현재 사이트에서 기존 번호 검색 0건 · 삭제 여부 미확정");
      break;
    }
    case "SMALL_00188": {
      const errorPage = html.replace(/<!--[\s\S]*?-->/g, " ");
      if (
        /<title>\s*오류안내 페이지\s*\|\s*셀리어스\s*<\/title>/.test(errorPage.slice(0, 1800)) &&
        /<script\b[^>]*>\s*alert\(["']현재 판매가능한 상품이 아닙니다\.["']\);/.test(errorPage) &&
        /<div id="validation_check">[\s\S]{0,150}<p class="cbg">\s*현재 판매가능한 상품이 아닙니다\.\s*<\/p>/.test(
          errorPage,
        )
      )
        return hint("ended", "셀리어스 해당 주소에서 현재 판매 불가 안내 · 종료 사유 미확인");
      const m = only(body, /상품코드\s+(SEL_\d+)\s+공급처코드\s+(\w+)/g);
      if (m?.[1] === c && /사업자 회원 로그인 후 확인/.test(body))
        return hint("members", "셀리어스 해당 상품 확인 · 사업자 회원 전용");
      break;
    }
    case "SMALL_00116":
      if (
        /판매사 로그인|회원 로그인/.test(body) ||
        /^\s*<meta\b[^>]{0,180}URL=\.\/\?menuType=intro&mode=login["'][^>]*>\s*$/i.test(html)
      )
        return hint("members", "셀파 판매사 로그인 필요");
      break;
  }
  const original = publicOfferObservation(l, html, address, checkedAt);
  return original.state === "observed" ? original : hint(undefined, "공개 화면에서 상품별 판매상태 미확인");
}

export function domesinSearch(code: string, status: 0 | 1) {
  if (!/^TS1[0-9]{5,12}$/.test(code)) throw Error("DOMESIN_CODE");
  return (
    "https://www.domesin.com/shop.html?p=search4_itemdetail.html&cid=&q=" +
    code +
    "&qtype=icode&search_conditions=%255B%255D&or_conditions=%255B%255D&start_date=&end_date=&tax=&status=" +
    status +
    "&deltype=&isreturn=&islimit=&price_min=&price_max=&adult=&is_overseas=ALL&sale_cnt_min=&sale_cnt_max=&v_grade=&q2=&q2_type=0"
  );
}
// Both positive and negative searches must echo the code, search mode and selected status.
export function domesinFilter(html: string, code: string, supplier: string, status: 0 | 1) {
  const { clean, body, blocked } = page(html);
  if (blocked || !/^TS1\d{5,12}$/.test(code) || !/^TV\d+$/.test(supplier)) return;
  const inputs = clean.match(/<input\b[^>]{1,800}>/gi) ?? [];
  const fields = inputs.filter((t) => attr(t, "id") === "headerSearchQ" && attr(t, "name") === "q");
  const selected = inputs.filter((t) => attr(t, "name") === "status" && /\schecked(?:\s|=|>)/i.test(t));
  const total = only(body, /검색 결과\s+([\d,]+)\s*개 상품/g)?.[1];
  if (
    fields.length !== 1 ||
    attr(fields[0], "value") !== code ||
    !/<option value=["']icode["'] selected(?:=["']selected["'])?>상품코드<\/option>/.test(clean) ||
    selected.length !== 1 ||
    attr(selected[0], "value") !== String(status) ||
    !clean.includes(
      selected[0] +
        (status === 0
          ? '<span class="es-radio-mark"></span> 판매중'
          : '<span class="es-radio-mark"></span> 품절/단종'),
    )
  )
    return;
  const matches = [...body.matchAll(/\b(TS\d+)\s+\[(TV\d+)\]/g)];
  if (total === "0" && !matches.length) return 0;
  if (
    total === "1" &&
    matches.length === 1 &&
    matches[0][1] === code &&
    matches[0][2] === supplier &&
    clean.includes("p=view.html&iid=" + code.slice(3) + "&")
  )
    return 1;
}
const pause = () => new Promise((resolve) => setTimeout(resolve, 800));
async function domesin(l: Link, url: string): Promise<Result> {
  if (!/^[1-9]\d{4,11}$/.test(l.code)) return miss(l, "도매의신 상품번호 확인 필요");
  const detail = await readPublicOffer(l, url, (link, html, actual, checkedAt) => {
    const { body, blocked } = page(html);
    const m = only(body, /상품코드\s*:\s*(TS\d+)\s+판매가\s*:/g);
    const vendor = only(body, /공급사코드\s*:\s*(TV\d+)\b/g);
    if (blocked) return miss(l, "도매의신 접근 제한", true);
    if (actual !== url || !m || m[1] !== "TS1" + l.code || !vendor)
      return miss(l, "도매의신 상세 상품·공급사 식별 필요");
    return { link, checkedAt, state: "unavailable", supplier: vendor[1] };
  });
  if (!detail.supplier) return detail;
  const supplier = detail.supplier,
    code = "TS1" + l.code;
  const counts: number[] = [];
  for (const status of [0, 1] as const) {
    await pause();
    const dest = domesinSearch(code, status);
    const filter = await readPublicOffer(l, dest, (_link, html, actual) => {
      if (page(html).blocked) return miss(l, "도매의신 검색 접근 제한", true);
      const found = actual === dest ? domesinFilter(html, code, supplier, status) : undefined;
      if (found !== undefined) counts.push(found);
      return miss(l, "도매의신 검색 조건 또는 공급사 확인 필요");
    });
    if (counts.length !== status + 1) return filter;
  }
  const [selling, closed] = counts;
  const proof = code + " · " + supplier + " · 판매중 " + selling + "건, 품절/단종 " + closed + "건";
  if (selling === closed) return { ...miss(l, proof + " · 검색 결과 불일치"), listing: "disputed", supplier };
  const result: Result = { ...miss(l, proof), supplier, listing: selling ? "selling" : "ended" };
  return readSupplierStatus(result);
}

export async function readStockListing(l: Link): Promise<Result> {
  const url = stockListingUrl(l);
  if (!url || l.mall === "SMALL_00069" || l.mall === "SMALL_00191" || l.mall === "SMALL_00014")
    return readReceiptStorefront(l);
  return l.mall === "SMALL_00190" ? domesin(l, url) : readPublicOffer(l, url, stockListingPage);
}
