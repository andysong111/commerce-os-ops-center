import { supplierIdentity } from "./supplier-identity.mjs";

const eventName = "commerce-os-lookup-offer-seller";
const lookups = new Map();
const unavailable = { status: "unknown", message: "판매자 미확인 · 상품 화면에서 상점 주소를 읽지 못했습니다." };
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

export function hasSellerReader() {
  return typeof document !== "undefined" && document.documentElement.dataset.commerceOsSellerReader === "1";
}

let nextRead = Promise.resolve();
function readWhenAvailable(offerId, relevant) {
  const work = nextRead.then(async () => {
    if (!relevant()) return null;
    let result = await readProduct(offerId);
    if (result?.status === "busy" && relevant()) {
      await delay(1000);
      if (relevant()) result = await readProduct(offerId);
    }
    return result;
  });
  nextRead = work.then(() => {}, () => {});
  return work;
}

function readProduct(offerId) {
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const finish = (result) => {
      clearTimeout(timer);
      document.removeEventListener(eventName + "-result", receive);
      resolve(result);
    };
    const receive = ({ detail }) => {
      if (detail?.id === id && detail.offerId === offerId) finish(detail.result);
    };
    const timer = setTimeout(() => finish(null), 12_000);
    document.addEventListener(eventName + "-result", receive);
    document.dispatchEvent(new CustomEvent(eventName, { detail: { id, offerId } }));
  });
}

// Entries are created only for edited fields or an explicit seller check.
export function currentSellerLookup(link) {
  const entry = lookups.get(supplierIdentity(link).key);
  return entry && entry.expires > Date.now() ? entry : null;
}

export function clearSellerLookups() {
  for (const [key, entry] of lookups) if (entry.done) lookups.delete(key);
}

export function startSellerLookup({ link, name, relevant, check, saved, retry = false }) {
  const { kind, key: offerId } = supplierIdentity(link);
  if (kind !== "offer" || !/^\d{6,20}$/.test(offerId) || !hasSellerReader()) return null;
  const existing = currentSellerLookup(link);
  if (existing && (!retry || !existing.done)) {
    if (!existing.done) existing.interests.add(relevant);
    return existing;
  }
  for (const [key, entry] of lookups) if (entry.expires < Date.now()) lookups.delete(key);
  const entry = { interests: new Set([relevant]), expires: Infinity, done: false };
  const isRelevant = () => [...entry.interests].some((checkField) => checkField());
  entry.promise = (async () => {
    // A partially typed number and a replaced field must not launch a tab or save evidence.
    await delay(500);
    if (!isRelevant()) return null;
    const original = await check(link, name);
    if (!["unknown", "name"].includes(original.status) || !isRelevant()) return original;
    const evidence = await readWhenAvailable(offerId, isRelevant);
    if (!isRelevant()) return null;
    if (evidence?.status === "busy") throw new Error("다른 창에서 판매자를 확인 중입니다. 잠시 후 다시 확인하세요.");
    if (evidence?.offerId !== offerId || supplierIdentity(evidence.detailUrl).kind !== "offer" ||
        supplierIdentity(evidence.detailUrl).key !== offerId) return original.status === "name" ? original : unavailable;
    if (evidence.status === "name" && evidence.name) {
      const decision = await check(link, evidence.name);
      return decision.status === "name" ? decision : original.status === "name" ? original :
        { status: "unknown", message: `판매자명 ${evidence.name} · 상점 주소 미확인` };
    }
    const shopIdentity = supplierIdentity(evidence.shop);
    if (evidence.status !== "shop" || shopIdentity.kind !== "shop" || shopIdentity.key !== evidence.shop) return original;
    const res = await fetch("/api/supplier-guard", { method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "content-type": "application/json" }, body: JSON.stringify({
        action: "observe", offerId, detailUrl: evidence.detailUrl, shop: evidence.shop, name: evidence.name || "",
      }) });
    const body = await res.json();
    if (res.status === 401 || res.status === 403) {
      const decision = await check("https://" + evidence.shop + "/", evidence.name || "");
      if (decision.status === "blocked") return decision;
      return original.status === "name" ? original : { status: "unknown", message: "판매 상점 연결을 저장하려면 운영 계정으로 로그인하세요." };
    }
    if (!res.ok || !body.ok || body.offerId !== offerId || body.shop !== evidence.shop ||
        !["clear", "blocked", "name"].includes(body.decision?.status)) {
      throw new Error(body.message || "판매 상점 저장을 확인하지 못했습니다. 다시 확인하세요.");
    }
    saved();
    return body.decision;
  })().catch((error) => ({ status: "error", stopSave: true, message: error.message || "판매 상점 확인에 실패했습니다." }))
    .then((decision) => {
      entry.done = true;
      entry.expires = Date.now() + 15_000;
      entry.interests.clear();
      if (!decision && lookups.get(offerId) === entry) lookups.delete(offerId);
      return decision;
    });
  lookups.set(offerId, entry);
  return entry;
}
