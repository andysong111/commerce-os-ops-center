import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { GET as previous } from "../download-hf106/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const base = await previous(new Request("http://localhost/download"));
  if (!base.ok) throw new Error("HF107_BASE_UNAVAILABLE");
  const files = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  if (manifest.version !== "0.6.66") throw new Error("HF107_BASE_VERSION_MISMATCH");
  function edit(file: string, before: string, after: string) {
    const source = strFromU8(files[file]).replaceAll("\r\n", "\n");
    if (source.split(before).length !== 2) throw new Error("HF107_SOURCE_MISMATCH " + file + " " + before);
    const changed = source.replace(before, () => after);
    new Function(changed);
    files[file] = strToU8(changed);
  }
  const cleanup = await readFile(path.join(process.cwd(), "public/shopling-stock-state-sync/owned-window-cleanup.js"), "utf8");
  new Function(cleanup);
  const bg = manifest.background.service_worker;
  edit(bg, 'importScripts("background-v098.js");', 'importScripts("background-v098.js");\n' + cleanup);
  edit("background-v101.js", "{ ...observed, originalSubmitReceipt: proof }",
    "{ ...observed, exactOwnerResultTabId: resultTabId, originalSubmitReceipt: proof }");
  const record = "await stockWindowCleanup.record(active, active.stockStateGroupReceiptsHf72.at(-1), false).catch(() => {});";
  for (const following of ["const configuredLimit", "await progress(active,"]) {
    const saved = "prepareCurrentGroupV092(active);\n      await saveActive(active);";
    edit("background-v092.js", saved + "\n      " + following, saved + "\n      " + record + "\n      " + following);
  }
  edit("background-v020.js", "await saveActive(null);\n  await chrome.alarms.clear",
    "if (evidence.stockPlanComplete === true) await stockWindowCleanup.record(active, evidence.stockStateGroupReceipts.at(-1), true).catch(() => {});\n  await saveActive(null);\n  await chrome.alarms.clear");
  edit("background-v097.js", "async function closeCompletedWindowsHf87(active, candidateTabId, acceptedPopupTabId) {",
    "async function closeCompletedWindowsHf87(active, candidateTabId, acceptedPopupTabId) {\n    if (active?.job?.stockPlanVersion === 2) return;");
  edit("background-v095.js", "const exact = await inspectExactA21TabV095(previous.tabId);",
    "if ((await chrome.tabs.query({})).some(tab => tab.openerTabId === previous.tabId)) return;\n    const exact = await inspectExactA21TabV095(previous.tabId);");
  manifest.version = "0.6.67";
  manifest.name = "Commerce OS · Shopling Stock State Sync HF107";
  manifest.action.default_title = "Shopling 상품·옵션 상태 전송 v0.6.67";
  files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2) + "\n");
  const zip = zipSync(files, { level: 9, mtime: new Date(2026, 11, 3) });
  const headers = { "cache-control": "no-store" };
  if (new URL(request.url).searchParams.get("verify") === "1") return Response.json({
    version: manifest.version, sha256: createHash("sha256").update(zip).digest("hex"), zipBytes: zip.byteLength,
  }, { headers });
  return new Response(zip, { headers: { ...headers, "content-type": "application/zip",
    "content-disposition": 'attachment; filename="commerce-os-shopling-stock-state-v0.6.67-hf107.zip"' } });
}
