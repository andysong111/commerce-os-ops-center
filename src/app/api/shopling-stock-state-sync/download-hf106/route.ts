import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { GET as getHf105 } from "../download-hf105/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const base = await getHf105(new Request("http://commerce-os.local/api/shopling-stock-state-sync/download-hf105"));
  if (!base.ok) throw new Error("HF106_BASE_DOWNLOAD_FAILED");
  const entries = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(entries["manifest.json"]));
  if (manifest.version !== "0.6.65") throw new Error("HF106_BASE_VERSION_MISMATCH");
  function patch(file: string, before: string, after: string) {
    const source = strFromU8(entries[file]);
    if (source.split(before).length !== 2) throw new Error("HF106_SOURCE_MISMATCH " + file);
    const next = source.replace(before, () => after);
    new Function(next);
    entries[file] = strToU8(next);
  }
  const source = (file: string) => readFile(path.join(process.cwd(), "public/shopling-stock-state-sync", file), "utf8");
  const [envelope, observer, delivery] = await Promise.all([
    source("receipt-delivery.js"), source("result-observation.js"), source("content-inbound-receipt-delivery.js"),
  ]);
  const store = "await chrome.storage.local.set({ [LAST_RESULT_KEY]: result });";
  const terminal = "async function finish(active, outcome, message, evidence = {}) {";
  patch("background-v020.js", terminal, envelope + "\n" + terminal);
  patch("background-v020.js", store, `
  const queued = inboundReceiptEnvelope(result);
  if (queued) {
    try { await chrome.storage.local.set({ [LAST_RESULT_KEY]: result, [queued.key]: queued.body }); }
    catch { ${store} }
  } else { ${store} }`);
  patch("content-ops-v025.js", "return startLockedMarketPlan(rawJob);",
    "return startLockedMarketPlan({ ...rawJob, receiptOrigin: location.origin });");
  patch("content-ops-v025.js", "if (data.type === PING) {", `if (data.type === "COMMERCE_OS_READ_INBOUND_RECEIPT") {
      const key = "commerceOsShoplingStockStateSyncLastResultV013";
      void chrome.storage.local.get(key).then(stored => {
        const result = stored[key];
        const parent = result?.job?.stockStateCoalescedJobsHf87?.[0];
        if (parent?.jobId === data.jobId && parent.barcode === data.barcode &&
            parent.receiptDraftId === data.draftId && parent.receiptOrigin === location.origin)
          postResultForJobs(result);
      }).catch(() => {});
      return;
    }
    if (data.type === PING) {`);
  patch("content-stock-result-v051.js", "async function publish() {", observer + "\n  async function publish() {");
  patch("content-stock-result-v051.js", "const counts = parseCounts(text);",
    "observeInboundResultTable(text);\n    const counts = parseCounts(text);");
  patch("background-v097.js", 'textSample: normalized.slice(-1200),', `tableSampleAt: globalThis.__commerceInboundTableTime?.signature === [totals.join(","), successes.join(","), failures.join(",")].join("|")
        ? globalThis.__commerceInboundTableTime.observedAt : null,
      textSample: normalized.slice(-1200),`);
  patch("background-v097.js", "acceptanceTrigger: trigger,", "acceptanceTrigger: trigger, workerFirstSampleAt: firstSeenAt, workerConfirmedAt: Date.now(),");
  const file = "content-inbound-receipt-delivery.js";
  new Function(delivery);
  entries[file] = strToU8(delivery);
  const ops = manifest.content_scripts.filter((s: { js: string[] }) => s.js.includes("content-ops-v025.js"));
  if (ops.length !== 1) throw new Error("HF106_OPS_BRIDGE_MISMATCH");
  ops[0].js.push(file);
  manifest.version = "0.6.66";
  manifest.name = "Commerce OS · Shopling Stock State Sync HF106";
  manifest.action.default_title = "Shopling 상품·옵션 상태 전송 v0.6.66";
  entries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2) + "\n");
  const zip = zipSync(entries, { level: 9, mtime: new Date(2026, 11, 3) });
  const headers = { "cache-control": "no-store" };
  if (new URL(request.url).searchParams.get("verify") === "1") return Response.json({
    ok: true, version: manifest.version, sha256: createHash("sha256").update(zip).digest("hex"), zipBytes: zip.byteLength,
  }, { headers });
  return new Response(zip, { headers: { ...headers, "content-type": "application/zip",
    "content-disposition": 'attachment; filename="commerce-os-shopling-stock-state-v0.6.66-hf106.zip"' } });
}
