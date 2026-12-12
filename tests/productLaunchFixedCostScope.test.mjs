import assert from "node:assert/strict";
import test from "node:test";
import { GET, POST } from "../src/app/api/china-order-manager/fixed-selling-costs/route.ts";

test("상품상세의 원가는 저장된 상품·출고 B코드로 제한되고 해제 직전에도 대상을 다시 확인한다", async t => {
  t.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    assert.equal(url.hostname, "fixed-cost.invalid");
    const table = url.pathname.split("/").pop();
    if (table === "product_launch_items") return Response.json([{item_id: "launch", item_payload: {barcode: main}}]);
    if (table === "product_launch_options") return Response.json(options.map((option, i) => ({
      item_id: "launch", option_id: String(i), option_payload: option,
    })));
    if (table === "commerce_bcode_fixed_selling_costs") {
      filters.push(url.searchParams.get("barcode"));
      return Response.json([]);
    }
    assert.fail("Unexpected request " + table);
  });
  const previous = { ...process.env };
  t.after(() => { process.env = previous; });
  process.env.OPS_LOGIN_DISABLED = "1";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixed-cost.invalid";
  process.env.SUPABASE_SECRET_KEY = "test";
  const base = "https://ops.invalid/api/china-order-manager/fixed-selling-costs";
  const scoped = base + "?itemId=launch";
  const read = async () => (await GET(new Request(scoped))).json();
  const main = "BGG1-1", other = "BBB2-2", part = "BCC2-1";
  const filters = [];
  let options = [{ barcode: other }];
  assert.deepEqual((await read()).codes, [main]);
  assert.ok(filters.at(-1).includes(main));
  options.push({ barcode: other, dispatchParts: [{ barcode: part, quantity: 2 }] });
  assert.deepEqual((await read()).codes, [other, part]);
  assert.ok(!filters.at(-1).includes(main));
  for (const action of ["save", "remove"]) {
    const response = await POST(new Request(scoped, { method: "POST", headers: { origin: "https://ops.invalid" },
      body: JSON.stringify({ action, barcode: main, unitCostKrw: 360 }) }));
    assert.equal(response.status, 409);
    assert.match((await response.json()).message, /B코드가 변경/);
  }
  options = [{ barcode: "" }, { barcode: "123456789012" }];
  assert.deepEqual((await read()).codes, []);
  options = [];
  assert.deepEqual((await read()).codes, [main]);
  assert.equal((await GET(new Request(base))).status, 200);
  assert.equal(filters.at(-1), null);
});
