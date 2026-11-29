import { supplierIdentity } from "./supplier-identity.mjs";
import { clearSellerLookups, currentSellerLookup, hasSellerReader, startSellerLookup } from "./supplier-lookup.mjs";

// Used only for new purchase links that the operator explicitly submits, including pasted batches.
export async function checkNewPurchaseLinks(values) {
  if (!hasSellerReader()) return;
  for (const link of new Set(values)) {
    const job = startSellerLookup({ link, name: "", relevant: () => true, check: checkSupplier, saved: notifySupplierListChange });
    const decision = await job?.promise;
    if (decision?.stopSave || decision?.status === "blocked") throw new Error(decision.message);
  }
}

let snapshot;
let request;
let expires = 0;
const changed = "commerce-os-supplier-policy-updated";

export function loadSupplierList() {
  if (snapshot && Date.now() < expires) return Promise.resolve(snapshot);
  if (request) return request;
  const pending = fetch("/api/supplier-guard", { cache: "no-store", credentials: "same-origin" })
    .then(async (res) => {
      const body = await res.json();
      if (!res.ok || !body.ok || !Array.isArray(body.registry?.rules) || !Array.isArray(body.registry?.links)) {
        throw new Error(body.message || "주문불가 목록을 불러오지 못했습니다.");
      }
      if (request === pending) {
        snapshot = body;
        expires = Date.now() + 15_000;
      }
      return body;
    }).finally(() => { if (request === pending) request = undefined; });
  request = pending;
  return pending;
}

// Only the management screen downloads the registry. Editor fields batch their own checks.
const decisions = new Map();
let queued = [];
let scheduled;

async function flushChecks() {
  const batch = queued.splice(0, 100);
  scheduled = queued.length ? setTimeout(flushChecks, 10) : undefined;
  try {
    const res = await fetch("/api/supplier-guard/check", {
      method: "POST", cache: "no-store", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: batch.map((entry) => entry.item) }),
    });
    const body = await res.json();
    if (!res.ok || !body.ok || !Array.isArray(body.decisions) || body.decisions.length !== batch.length) {
      throw new Error("상품 판정을 불러오지 못했습니다.");
    }
    batch.forEach((entry, index) => entry.resolve(body.decisions[index]));
  } catch (error) {
    for (const entry of batch) {
      if (decisions.get(entry.key)?.promise === entry.promise) decisions.delete(entry.key);
      entry.reject(error);
    }
  }
}

function checkSupplier(link, name) {
  const key = JSON.stringify([link, name]);
  const cached = decisions.get(key);
  if (cached && Date.now() < cached.expires) return cached.promise;
  if (decisions.size > 500) decisions.clear();
  let entry;
  const promise = new Promise((resolve, reject) => { entry = { key, item: { link, name }, resolve, reject }; });
  entry.promise = promise;
  queued.push(entry);
  decisions.set(key, { promise, expires: Date.now() + 15_000 });
  if (!scheduled) scheduled = setTimeout(flushChecks, 10);
  return promise;
}

function invalidate() {
  clearSellerLookups();
  decisions.clear();
  expires = 0;
  request = undefined;
  window.dispatchEvent(new Event(changed));
}

export function notifySupplierListChange() {
  try { localStorage.setItem(changed, crypto.randomUUID()); } catch { /* Other tabs refresh on focus. */ }
  invalidate();
}

if (typeof window !== "undefined" && !customElements.get("supplier-purchase-notice")) {
  const entered = (event) => {
    if (!event.isTrusted || !(event.target instanceof HTMLInputElement) || !hasSellerReader()) return;
    const field = event.target;
    // A manually typed number is complete on field change or save. A paste can be checked immediately.
    if (event.type === "input" && /^\d+$/.test(field.value) && event.inputType === "insertText" && (event.data?.length ?? 1) <= 1) return;
    const notice = field.closest("[data-supplier-field]")?.querySelector("supplier-purchase-notice");
    const offerId = supplierIdentity(field.value).key;
    if (notice && offerId) notice.startLookup(field.value, () => field.isConnected && supplierIdentity(field.value).key === offerId);
  };
  document.addEventListener("input", entered, true);
  document.addEventListener("change", entered, true);
  window.addEventListener("storage", (event) => { if (event.key === changed) invalidate(); });
  window.addEventListener("focus", invalidate);
  customElements.define("supplier-purchase-notice", class extends HTMLElement {
    static get observedAttributes() { return ["link", "supplier"]; }
    refresh = () => {
      const run = this.run = (this.run || 0) + 1;
      clearTimeout(this.timer);
      this.replaceChildren();
      delete this.dataset.status;
      const link = this.getAttribute("link") || "";
      const name = this.getAttribute("supplier") || "";
      if (!this.isConnected || (supplierIdentity(link).kind === "other" && !name.trim())) return;
      this.timer = setTimeout(async () => {
        try {
          const lookup = currentSellerLookup(link);
          if (lookup && !lookup.done) {
            this.dataset.status = "checking";
            this.textContent = "판매자 자동 확인 중…";
          }
          const decision = (await lookup?.promise) || await checkSupplier(link, name);
          if (!this.isConnected || run !== this.run) return;
          this.render(decision, link, name);
        } catch {
          if (this.isConnected && run === this.run) this.render({ status: "error", message: "주문불가 목록 조회 실패 · 저장 시 재확인합니다." }, link, name);
        }
      }, 100);
    };
    startLookup(link, relevant, retry = false) {
      const entry = startSellerLookup({ link, name: this.getAttribute("supplier") || "", relevant, check: checkSupplier, saved: notifySupplierListChange, retry });
      if (entry) this.refresh();
    }
    connectedCallback() {
      this.setAttribute("role", "status");
      this.style.cssText = "display:block;grid-column:1/-1;font-size:12px;font-weight:600;line-height:1.6;overflow-wrap:anywhere";
      window.addEventListener(changed, this.refresh);
      if (this.hasAttribute("check-preview") && hasSellerReader()) {
        this.observer = new IntersectionObserver(([entry]) => {
          this.inView = entry.isIntersecting;
          if (this.inView) this.checkPreview();
        });
        this.observer.observe(this);
      }
      this.refresh();
    }
    checkPreview() {
      const link = this.getAttribute("link") || "";
      this.startLookup(link, () => this.inView && this.isConnected && this.getAttribute("link") === link);
    }
    disconnectedCallback() {
      this.observer?.disconnect();
      this.inView = false;
      clearTimeout(this.timer);
      window.removeEventListener(changed, this.refresh);
    }
    attributeChangedCallback() {
      if (this.inView) this.checkPreview();
      else this.refresh?.();
    }
    render(decision, link, name) {
      this.replaceChildren();
      this.dataset.status = decision.status;
      if (decision.status === "other") return;
      this.style.color = decision.status === "blocked" ? "#9f1239" : decision.status === "clear" ? "#166534" : "#854d0e";
      const text = document.createElement("span");
      text.textContent = decision.message;
      this.append(text);
      const field = this.closest("[data-supplier-field]")?.querySelector("input");
      if (field && (decision.status === "blocked" || decision.status === "needs-offer")) {
        const replace = document.createElement("button");
        replace.type = "button";
        replace.textContent = "링크 교체";
        replace.style.cssText = "margin-left:8px;text-decoration:underline;cursor:pointer";
        replace.addEventListener("click", () => {
          field.focus();
          field.select();
        });
        this.append(replace);
      }
      if (hasSellerReader() && ["unknown", "name", "error"].includes(decision.status) && supplierIdentity(link).kind === "offer") {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = "판매자 자동 확인";
        retry.style.cssText = "margin-left:8px;text-decoration:underline;cursor:pointer";
        retry.addEventListener("click", () => this.startLookup(link, () => this.isConnected && this.getAttribute("link") === link, true));
        this.append(retry);
      }
      if (location.pathname === "/supplier-guard") return;
      const manage = document.createElement("a");
      const url = new URL("/supplier-guard", location.origin);
      const item = supplierIdentity(link);
      if (item.kind === "offer") url.searchParams.set("offer", item.key);
      if (item.kind === "shop") url.searchParams.set("shop", item.key);
      if (name) url.searchParams.set("name", name);
      manage.href = url.toString();
      manage.target = "_blank";
      manage.rel = "noopener";
      manage.style.cssText = "margin-left:8px;text-decoration:underline";
      manage.textContent = decision.status === "unknown" || decision.status === "name" ? "상점 확인·연결" : "주문불가 목록";
      this.append(manage);
    }
  });
}
