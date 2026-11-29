// Only product detail URLs identify offers. Store navigation can carry an unrelated offerId.
const offerNumber = /^\d{6,20}$/;
import { sellerStoreHost } from "../../keyword-lab-collector/supplier-shop.mjs";

export function expand1688ProductNumber(value) {
  const input = String(value ?? "").trim();
  return offerNumber.test(input) ? `https://detail.1688.com/offer/${input}.html` : input;
}

export function supplierIdentity(value) {
  const input = expand1688ProductNumber(value);
  let url;
  try {
    url = new URL(/^(?:[\w-]+\.)*1688\.com(?:[/?#]|$)/i.test(input) ? "https://" + input : input);
  } catch {
    return { kind: "other", key: "" };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!/(^|\.)1688\.com$/.test(host)) return { kind: "other", key: "" };
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) {
    return { kind: "unresolved", key: "" };
  }
  if (sellerStoreHost(url)) return { kind: "shop", key: host };
  const offerId = url.pathname.match(/^\/offer\/(\d{1,20})\.html\/?$/i)?.[1];
  if (offerId && /^(?:detail(?:\.m)?|m)\.1688\.com$/.test(host)) return { kind: "offer", key: offerId };
  if (host === "detail.m.1688.com" && url.pathname === "/page/index.htm") {
    const values = url.searchParams.getAll("offerId");
    if (values.length === 1 && offerNumber.test(values[0])) return { kind: "offer", key: values[0] };
  }
  return { kind: "unresolved", key: "" };
}

export function supplierNameKey(value) {
  return String(value ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

export function decideSupplier(registry, input, name = "") {
  const { kind, key } = supplierIdentity(input);
  if (kind === "other" && !name) return { status: "other", message: "" };
  const link = kind === "offer" ? registry.links.find((entry) => entry.offerId === key) : null;
  const shop = kind === "shop" ? key : link?.shop;
  const active = registry.rules.filter((rule) => !rule.releasedAt);
  const rule = active.find((r) => r.kind === "offer" && kind === "offer" && r.key === key)
    ?? active.find((r) => r.kind === "shop" && r.key === shop);
  if (rule) {
    const target = rule.kind === "offer" ? `상품 ${key}` : `상점 ${rule.label || rule.key}`;
    return { status: "blocked", message: `주문불가 · ${target} · ${rule.reason}${rule.note ? " · " + rule.note : ""}` };
  }
  if (kind === "unresolved" || kind === "shop") {
    return { status: "needs-offer", message: "발주용으로 사용할 1688 상품 상세주소 또는 상품번호를 입력하세요." };
  }
  const nameKey = supplierNameKey(name || link?.name);
  const match = nameKey && active.find((r) => r.kind !== "offer" && supplierNameKey(r.label) === nameKey);
  if (match) return { status: "name", message: `등록 업체명 일치 · ${match.label} · ${match.reason} · 상점 주소를 확인하세요.` };
  if (kind !== "offer") return { status: "other", message: "" };
  return shop ? { status: "clear", message: "확인된 상점 · 주문불가 목록에 일치하는 항목이 없습니다." }
    : { status: "unknown", message: "판매자 미확인" };
}
