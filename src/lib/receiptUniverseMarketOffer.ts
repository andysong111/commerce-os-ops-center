import type {
  StorefrontLink,
  StorefrontObservation,
} from "./receiptMarketObservation";
import { ownStoreLink, storeProductNumber } from "./restockAlertCore.ts";

// These are public product routes from Shopling's linkage records. Some markets only expose a seller portal.
const routes: Record<string, string> = {
  SMALL_00001: "https://itempage3.auction.co.kr/DetailView.aspx?itemno=",
  SMALL_00002: "https://item.gmarket.co.kr/Item?goodscode=",
  SMALL_00003: "https://www.11st.co.kr/products/",
  SMALL_00005: "https://www.gsshop.com/prd/prd.gs?prdid=",
  SMALL_00019: "https://shinsegaemall.ssg.com/item/itemView.ssg?itemId=",
  SMALL_00107: "https://www.ownerclan.com/V2/product/view.php?selfcode=",
  SMALL_00112: "https://m.a-bly.com/goods/",
  SMALL_00116:
    "https://www.hubseller.co.kr/?menuType=product&mode=view&prodCode=",
  SMALL_00130: "https://www.lotteon.com/p/product/",
  SMALL_00165: "https://www.sellingkok.com/shop/item.php?it_id=",
  SMALL_00168: "https://m.inqten.com/goods/view?no=",
  SMALL_00179: "https://www.tobizon.co.kr/mall/goods/goods_view.php?goodscd=",
  SMALL_00188: "https://sellius.kr/shop/item.php?it_id=",
  SMALL_00190: "https://www.domesin.com/shop.html?p=view.html&iid=",
  SMALL_00191: "https://www.temu.com/goods.html?goods_id=",
};
export function marketProductUrl(l: StorefrontLink): string {
  if (!/^[A-Za-z0-9_-]{1,50}$/.test(l.code)) return "";
  if (l.mall === "SMALL_00069" && /^\d{1,14}$/.test(l.code))
    return (
      "https://mobile.domeggook.com/api/v1/item/" + l.code + "?market=dome"
    );
  if (
    l.mall === "SMALL_00014" &&
    l.account === "andy801" &&
    /^\d+$/.test(l.code)
  )
    return ownStoreLink(l.code);
  if (
    l.mall === "SMALL_00004" &&
    l.account === "andy8010@naver.com" &&
    /^\d+$/.test(l.code)
  )
    return "https://smartstore.naver.com/ssjshop/products/" + l.code;
  if (
    l.mall === "SMALL_00101" &&
    l.account === "andy8010@naver.com 동네일등" &&
    /^\d+$/.test(l.code)
  )
    return "https://store.kakao.com/ssjshop/products/" + l.code;
  if (l.mall === "SMALL_00177" && /^[1-9]\d{0,13}$/.test(l.code))
    return "https://www.onch3.co.kr/dbcenter_renewal/dbcenter_view.html?num=" + l.code;
  if (l.mall === "SMALL_00180" && /^AZ\d+$/.test(l.code))
    return "https://www.domeatoz.com/product/" + Number(l.code.slice(2));
  return routes[l.mall] ? routes[l.mall] + l.code : "";
}
const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const price = (v: unknown) =>
  (typeof v === "number" || typeof v === "string") &&
  /^\d+(?:\.0+)?$/.test(String(v)) &&
  Number.isSafeInteger(Number(v)) &&
  Number(v) > 0
    ? Number(v)
    : undefined;
function offerMatches(
  link: StorefrontLink,
  offerUrl: unknown,
  sku: unknown,
  source: URL,
) {
  if (typeof offerUrl === "string" && offerUrl) {
    let u: URL;
    try {
      u = new URL(offerUrl, source);
    } catch {
      return false;
    }
    if (link.mall === "SMALL_00014")
      return storeProductNumber(u.href) === link.code;
    if (u.origin !== source.origin) return false;
    const segments = u.pathname.split("/");
    if (
      segments.includes(link.code) ||
      [...u.searchParams.values()].includes(link.code)
    )
      return true;
    return false;
  }
  return String(sku ?? "") === link.code;
}
export function publicOfferObservation(
  link: StorefrontLink,
  html: string,
  address: string,
  checkedAt: string,
): StorefrontObservation {
  const fail = (reason: string): StorefrontObservation => ({
    link,
    checkedAt,
    state: "unavailable",
    reason,
  });
  const url = marketProductUrl(link);
  if (!url) return fail("판매자 자료 필요");
  const source = new URL(address);
  if (new URL(url).origin !== source.origin) return fail("판매처 주소 미확인");
  const offers: { base: number; onSale?: boolean; pack?:number }[] = [];
  let sellerUnknown = false;
  for (const match of html.matchAll(
    /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
  )) {
    let root: unknown;
    try {
      root = JSON.parse(match[1]);
    } catch {
      continue;
    }
    const nodes = Array.isArray(root)
      ? root
      : Array.isArray(obj(root)["@graph"])
        ? (obj(root)["@graph"] as unknown[])
        : [root];
    for (const node of nodes) {
      const product = obj(node);
      if (product["@type"] !== "Product") continue;
      const entries = Array.isArray(product.offers)
        ? product.offers
        : [product.offers];
      if (entries.length !== 1) continue;
      const offer = obj(entries[0]),
        base = price(offer.price);
      if (
        offer["@type"] !== "Offer" ||
        offer.priceCurrency !== "KRW" ||
        base === undefined ||
        !offerMatches(link, offer.url ?? product.url, product.sku, source)
      )
        continue;
      // Only a known merchant's own site proves ownership without the offer's seller identifier.
      if (
        link.mall !== "SMALL_00014" &&
        obj(offer.seller).identifier !== link.account &&
        obj(offer.seller)["@id"] !== link.account
      ) {
        sellerUnknown = true;
        continue;
      }
      const availability = String(offer.availability ?? "").replace(
        /^https?:\/\/schema\.org\//,
        "",
      );
      // Minimum order and inventory quantities are different from pieces in one sale unit.
      const properties = [product.additionalProperty ?? []].flat().map(obj);
      const unitFields = properties.filter(p =>
        p["@type"]==="PropertyValue" && ["판매단위수량","판매구성수량"].includes(String(p.name).replace(/\s/g,"")));
      const pack = unitFields.length===1 ? price(unitFields[0].value) : undefined;
      offers.push({
        base,
        ...(pack ? {pack} : {}),
        onSale:
          availability === "InStock"
            ? true
            : availability === "OutOfStock"
              ? false
              : undefined,
      });
    }
  }
  if (offers.length !== 1)
    return fail(
      sellerUnknown
        ? "마켓 판매자 계정 미확인"
        : "상품별 단일 구매가 확인 필요",
    );
  return { link, checkedAt, state: "observed", ...offers[0] };
}
export async function readPublicOffer(
  link: StorefrontLink,
  address: string,
  interpret = publicOfferObservation,
): Promise<StorefrontObservation> {
  const unknown = (
    reason: string,
    holdMarket = false,
  ): StorefrontObservation => ({
    link,
    checkedAt: new Date().toISOString(),
    state: "unavailable",
    reason,
    holdMarket,
  });
  let url = new URL(address);
  const signal = AbortSignal.timeout(8500);
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(url, {
        cache: "no-store",
        redirect: "manual",
        signal,
        headers: {
          Accept: "text/html",
          "User-Agent": "CommerceOS market price audit",
        },
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        await res.body?.cancel();
        const location = res.headers.get("location");
        if (!location) return unknown("마켓 이동 주소 미확인");
        const next = new URL(location, url);
        if (next.origin !== url.origin || next.username || next.password)
          return unknown("판매처 이동 주소 확인 필요");
        url = next;
        continue;
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel();
        return unknown(
          "마켓 조회 응답 " + res.status,
          [401, 403, 429].includes(res.status),
        );
      }
      const reader = res.body.getReader(),
        decoder = new TextDecoder(
          /euc[-_]kr|cp949|ks_c_5601/i.test(
            res.headers.get("content-type") || "",
          )
            ? "euc-kr"
            : "utf-8",
        );
      let html = "",
        size = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.length;
        if (size > 2_500_000) {
          await reader.cancel();
          return unknown("마켓 상세 응답 크기 확인 필요");
        }
        html += decoder.decode(part.value, { stream: true });
      }
      return interpret(
        link,
        html + decoder.decode(),
        url.href,
        new Date().toISOString(),
      );
    }
  } catch {
    return unknown("마켓 독립 조회 응답 미확인");
  }
  return unknown("판매처 이동 주소 확인 필요");
}
