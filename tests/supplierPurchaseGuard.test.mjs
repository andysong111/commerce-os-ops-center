import assert from "node:assert/strict";
import test from "node:test";
import { decideSupplier, supplierIdentity } from "../public/product-launch-tracker-app/lib/supplier-identity.mjs";
import { chinaLinkUsagePatch, replaceWithPurchaseAlternate } from "../public/product-launch-tracker-app/lib/china-product-links.mjs";
import { applySupplierAction, changeSupplierRegistry, readSupplierRegistry, recordObservedSupplier } from "../src/lib/supplierPurchaseRegistry.ts";
import { assertChangedLaunchLinks, assertPurchaseLinksAllowed, preparePurchaseMetadataLinks } from "../src/lib/supplierPurchaseGuard.ts";
import { requestLaunchEditorJson } from "../src/lib/productLaunchEditorRequest.ts";
import { parse1688OfferLink } from "../local-agent/src/alibaba1688-cart-plan.mjs";
import { createOpsCenterDraftClient } from "../local-agent/src/ops-center-draft-client.mjs";

const first = "910000000001", second = "910000000002", alternative = "910000000003";
const shop = "shop9000000000001.1688.com", otherShop = "samplefactory.1688.com";
const label = "예시 공급처";
const sample = { action: "block", kind: "shop", value: "https://" + shop + "/?offerId=" + first,
  name: label, reason: "기타", offers: [first, second] };
const date = "2026-01-01T00:00:00Z";
const empty = () => ({ rules: [], links: [] });
const offer = (id) => "https://detail.1688.com/offer/" + id + ".html";
const matches = (status) => (error) => error.status === status;
const usage = (primary, others = [], detail = "") => ({ id: "item", chinaLinkUsage: {
  commonUrl: "", purchaseUrl: primary, purchaseAlternates: others, detailPageUrl: detail,
} });

test("store navigation cannot substitute the previous product number for a second offer", () => {
  const registry = applySupplierAction(empty(), sample, date);
  for (const value of [first, offer(second) + "?spm=x&offerId=" + first, "https://" + shop + "/?offerId=" + alternative]) {
    assert.equal(decideSupplier(registry, value).status, "blocked");
  }
  assert.deepEqual(registry.links.map((l) => [l.offerId, l.shop]), [[first, shop], [second, shop]]);
  assert.equal(decideSupplier(registry, offer(alternative)).status, "unknown");
  assert.equal(decideSupplier(registry, offer(alternative), label).status, "name");
  assert.equal(decideSupplier(registry, "", "  " + label + " ").status, "name");
  const linkedOther = applySupplierAction(registry, { action: "link", offer: alternative, shop: otherShop }, date);
  assert.equal(decideSupplier(linkedOther, alternative).status, "clear");
  assert.throws(() => applySupplierAction(linkedOther, { action: "link", offer: alternative, shop }, date), matches(409));
  assert.throws(() => applySupplierAction(linkedOther, sample, date), matches(409));
  assert.equal(decideSupplier(linkedOther, "https://" + otherShop + "/?offerId=" + first).status, "needs-offer");
});

test("only product URLs establish an offer; companion cart parser uses the same identifier", () => {
  for (const value of [second, offer(second), "https://detail.m.1688.com/page/index.htm?offerId=" + second]) {
    assert.deepEqual(supplierIdentity(value), { kind: "offer", key: second });
    assert.deepEqual(parse1688OfferLink(value), { offerId: second, url: offer(second) });
  }
  for (const value of ["https://" + shop + "/offer/" + second + ".html", "https://detail.1688.com.attacker.invalid/offer/" + second + ".html",
    "https://example.invalid/?offerId=" + second, "https://m.1688.com/s/short", "https://detail.1688.com@invalid.test/offer/" + second + ".html",
    "https://detail.m.1688.com/page/index.htm?offerId=" + first + "&offerId=" + second, offer(second) + "/bad"]) {
    assert.notEqual(supplierIdentity(value).kind, "offer");
    assert.equal(parse1688OfferLink(value), null);
  }
});

test("named storefronts retain their host identity and 1688 service pages cannot become a supplier", () => {
  assert.deepEqual(supplierIdentity("https://" + otherShop + "/?offerId=" + first), { kind: "shop", key: otherShop });
  for (const host of ["detail", "m", "trade", "login", "cart", "s", "winport", "company", "api", "www"]) {
    assert.notEqual(supplierIdentity("https://" + host + ".1688.com/").kind, "shop");
  }
  for (const url of ["https://" + otherShop + "/redirect", "https://" + otherShop + ".invalid/", "https://user@" + otherShop]) {
    assert.notEqual(supplierIdentity(url).kind, "shop");
  }
});

test("name-only rules warn, explicit item rules block only that item, release preserves history", () => {
  let state = applySupplierAction(empty(), { action: "block", kind: "name", value: label, reason: "배송지연" }, date);
  assert.equal(decideSupplier(state, second, label).status, "name");
  state = applySupplierAction(state, { action: "block", kind: "offer", value: second, reason: "기타" }, date);
  assert.equal(decideSupplier(state, second, label).status, "blocked");
  assert.equal(decideSupplier(state, first).status, "unknown");
  const releaseDate = "2026-01-02T00:00:00Z";
  state = applySupplierAction(state, { action: "release", id: state.rules[1].id }, releaseDate);
  assert.equal(decideSupplier(state, second, label).status, "name");
  assert.equal(state.rules[1].releasedAt, releaseDate);
  assert.throws(() => applySupplierAction(state, { action: "block", kind: "shop", value: first, reason: "기타" }, date), matches(400));
  assert.throws(() => applySupplierAction(state, { ...sample, offers: [first, "잘못된 번호"] }, date), matches(400));
  assert.equal(state.links.length, 0);
});

// A loopback-only PostgREST contract double uses the same filters and returned shape as the private row.
function storage(t) {
  let row = null, writes = 0, reads = 0, offline = false;
  for (const [key, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:19722", SUPABASE_SECRET_KEY: "sb_secret_test" })) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  t.mock.method(globalThis, "fetch", async (raw, init) => {
    const url = new URL(raw);
    assert.equal(url.origin, "http://127.0.0.1:19722");
    assert.equal(url.pathname, "/rest/v1/commerce_operation_runs");
    if (offline) return Response.json({ message: "unavailable" }, { status: 503 });
    if (init.method === "GET") {
      ++reads;
      assert.equal(url.searchParams.get("source_event_id"), "eq.1688-supplier-purchase-policy:v1");
      return Response.json(row ? [row] : []);
    }
    const body = JSON.parse(init.body);
    if (init.method === "POST" && row) return Response.json({ code: "23505" }, { status: 409 });
    if (init.method === "PATCH" && (!row || url.searchParams.get("updated_at") !== "eq." + row.updated_at)) return Response.json([]);
    row = { result_snapshot: body.result_snapshot, updated_at: new Date(1000 * ++writes).toISOString() };
    return Response.json([row]);
  });
  return { writes: () => writes, reads: () => reads, offline: () => { offline = true; } };
}

test("persistent registry rejects stale edits and concurrent writes without partially recording a shop", async (t) => {
  const db = storage(t);
  assert.deepEqual(await readSupplierRegistry(), { revision: null, registry: empty() });
  const firstWrite = await Promise.allSettled([0, 1].map(() => changeSupplierRegistry({ ...sample, revision: null }, "test")));
  assert.equal(firstWrite.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(firstWrite.find((result) => result.status === "rejected").reason.status, 409);
  const { registry, revision } = await readSupplierRegistry();
  assert.equal(registry.links.length, 2);
  const edits = await Promise.allSettled([0, 1].map(() => changeSupplierRegistry({ action: "release", id: registry.rules[0].id, revision }, "test")));
  assert.equal(edits.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(edits.find((result) => result.status === "rejected").reason.status, 409);
  const next = await readSupplierRegistry();
  assert.equal(decideSupplier(next.registry, second).status, "clear");
  await assert.rejects(changeSupplierRegistry({ ...sample, value: otherShop, offers: [alternative, first], revision: next.revision }, "test"), matches(409));
  assert.deepEqual(next, await readSupplierRegistry());
  assert.equal(db.writes(), 2);
});

test("safe replacement removes the blocked purchase link, preserves detail material, and allows the cart", async (t) => {
  storage(t);
  await changeSupplierRegistry({ ...sample, revision: null }, "test");
  await assert.rejects(assertPurchaseLinksAllowed([second]), matches(422));
  const before = { id: "item", primaryChinaProductLink: offer(first), chinaProductLinks: [offer(first), offer(alternative)] };
  const split = replaceWithPurchaseAlternate({ commonUrl: offer(first), purchaseUrl: "", detailPageUrl: "",
    purchaseAlternates: [offer(alternative)] }, 0);
  const selected = { id: "item", ...chinaLinkUsagePatch(before, split) };
  assert.deepEqual(selected.chinaProductLinks, [offer(alternative)]);
  assert.equal(selected.detailPageSource.primaryUrl, offer(first));
  await assertChangedLaunchLinks([before], [selected]);
  const allowAlternate = await preparePurchaseMetadataLinks([alternative], [first, second]);
  assert.equal(allowAlternate(offer(first)), false);
  assert.equal(allowAlternate(offer(alternative)), true);
  await assertPurchaseLinksAllowed(selected.chinaProductLinks);
});

test("preserving an old link for unrelated edits is allowed; newly selected primary and alternates are always checked", async (t) => {
  const db = storage(t);
  await changeSupplierRegistry({ ...sample, revision: null }, "test");
  const readCount = db.reads();
  const old = usage(offer(first));
  await assertChangedLaunchLinks([old], [{ ...old, name: "제목 수정" }]);
  await assertChangedLaunchLinks([usage("")], [usage("", [], offer(first))]);
  assert.equal(db.reads(), readCount);
  await assert.rejects(assertChangedLaunchLinks([usage("", [offer(first)])], [usage(offer(first))]), matches(422));
  await assert.rejects(assertChangedLaunchLinks([], [usage(offer(alternative), [offer(first)])]), matches(422));
  db.offline();
  await assert.rejects(assertPurchaseLinksAllowed([alternative]), matches(503));
  await assertPurchaseLinksAllowed(["https://item.taobao.com/item.htm?id=1"]);
});

test("blocked saves are surfaced exactly once and temporary server failures still retry", async (t) => {
  const responses = [Response.json({ message: "주문불가" }, { status: 422 }), Response.json({}, { status: 503 }), Response.json({ ok: true })];
  const fetchMock = t.mock.method(globalThis, "fetch", () => Promise.resolve(responses.shift()));
  await assert.rejects(requestLaunchEditorJson("/edit", { method: "PATCH" }), /주문불가/);
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(await requestLaunchEditorJson("/edit"), { ok: true });
  assert.equal(fetchMock.mock.callCount(), 3);
});

test("seller card links a new offer to its exact restricted shop before ordering and never replaces a confirmed seller", async (t) => {
  const db = storage(t);
  await changeSupplierRegistry({ ...sample, revision: null }, "owner");
  const sighting = { offerId: alternative, detailUrl: offer(alternative), shop, name: label };
  for (const bad of [{ ...sighting, detailUrl: offer(first) }, { ...sighting, detailUrl: "https://" + shop + "/?offerId=" + alternative },
    { ...sighting, shop: shop + ".example" }, { ...sighting, shop: otherShop + "/?shop=" + shop }]) {
    await assert.rejects(recordObservedSupplier(bad, "owner"), matches(400));
  }
  const [one, again] = await Promise.all([recordObservedSupplier(sighting, "owner"), recordObservedSupplier(sighting, "owner")]);
  assert.deepEqual(one, again);
  assert.equal(one.decision.status, "blocked");
  assert.equal(db.writes(), 2);
  await assert.rejects(assertPurchaseLinksAllowed([alternative]), matches(422));
  await assert.rejects(recordObservedSupplier({ ...sighting, shop: otherShop }, "owner"), matches(409));
  const otherId = "910000000004";
  const clear = await recordObservedSupplier({ ...sighting, offerId: otherId, detailUrl: offer(otherId), shop: otherShop, name: "다른 상점" }, "owner");
  assert.equal(clear.decision.status, "clear");
  await assertPurchaseLinksAllowed([otherId]);
  const { registry } = await readSupplierRegistry();
  assert.equal(registry.links.find((link) => link.offerId === alternative)?.source, "detail-seller-card");
  assert.equal(registry.links.find((link) => link.offerId === first)?.source, undefined);
});

test("cart only accepts a fresh positive reply for the exact requested offer IDs", async () => {
  const ids = [first, second];
  for (const reply of [{ ok: true, offerIds: [first], externalOrderExecuted: false }, { ok: true, offerIds: ids }]) {
    const client = createOpsCenterDraftClient({ opsOrigin: "http://127.0.0.1:19722" }, {
      fetchImpl: async (url, init) => {
        assert.ok(url.endsWith("/supplier-check"));
        assert.deepEqual(JSON.parse(init.body), { offerIds: ids });
        return Response.json(reply);
      },
    });
    await assert.rejects(client.assertPurchaseOffersAllowed("qa", ids));
  }
});
