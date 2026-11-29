import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { unzipSync } from "fflate";
import { GET } from "../src/app/api/keyword-engine-elon-lab/collector-zip/route.ts";

test("the separate seller reader installs alongside the full collector", async () => {
  const url = "https://commerce-os-ops-center.vercel.app/api/keyword-engine-elon-lab/collector-zip";
  for (const sellerOnly of [false, true]) {
    const response = await GET(new Request(sellerOnly ? url + "?tool=supplier" : url));
    assert.equal(response.status, 200);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
    for (const file of [manifest.action.default_popup, manifest.background.service_worker,
      ...manifest.content_scripts.flatMap((entry) => entry.js), ...manifest.web_accessible_resources.flatMap((entry) => entry.resources),
      "supplier-check.js"]) {
      assert.deepEqual(Buffer.from(files[file]), await readFile("public/keyword-lab-collector/" + file));
    }
    assert.equal("content-ops.js" in files, !sellerOnly);
    if (sellerOnly) {
      assert.deepEqual(manifest.host_permissions.sort(), ["https://commerce-os-ops-center.vercel.app/*", "https://detail.1688.com/*"]);
      assert.equal(Object.keys(files).length, 7);
    }
  }
});
