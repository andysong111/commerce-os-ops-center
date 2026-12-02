import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { GET as previous } from "../../v0349/download/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const base = await previous();
  if (!base.ok) throw new Error("SEO_CLEANUP_BASE_UNAVAILABLE");
  const files = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  if (manifest.version !== "0.3.49") throw new Error("SEO_CLEANUP_BASE_MISMATCH");
  const worker = manifest.background.service_worker;
  let source = strFromU8(files[worker]).replaceAll("\r\n", "\n");
  function replace(before: string, after: string, expected = 1) {
    if (source.split(before).length !== expected + 1) throw new Error("SEO_CLEANUP_SOURCE_MISMATCH " + before);
    source = source.split(before).join(after);
  }
  const cleanup = await readFile(path.join(process.cwd(), "public/shopling-market-sender-v0337/owned-window-cleanup.js"), "utf8");
  replace("function getWorkerMeta() {", cleanup + "\nfunction getWorkerMeta() {");
  replace("workerTabId,\n    a18CloneVerified: true,", "workerTabId, rootUrl: ready.url,\n    a18CloneVerified: true,");
  const bind = "const assignment = {\n        goodsKey: task.goodsKey,\n        task,\n        rootWindowId: cloned.workerWindowId,";
  replace(bind, "await chrome.storage.session.set({[seoCleanupRoot(runId,task.goodsKey)]: {root:cloned.workerTabId,window:cloned.workerWindowId,rootUrl:cloned.rootUrl}}).catch(() => {});\n      " + bind);
  replace("sender, preserveSender = false) {", "sender, preserveSender = false, requiresResult = true) {");
  replace("sender, Boolean(message.preserveSenderWindow))", "sender, Boolean(message.preserveSenderWindow), message.requiresResult !== false)");
  const content = "content-group-canary.mjs";
  const contentSource = strFromU8(files[content]);
  const contentAnchor = "preserveSenderWindow,";
  if (contentSource.split(contentAnchor).length !== 2) throw new Error("SEO_CLEANUP_CONTENT_MISMATCH");
  files[content] = strToU8(contentSource.replace(contentAnchor, "preserveSenderWindow, requiresResult: ['submit_armed','submit_clicked'].includes(state.stage) || state.outcome === 'sent',"));
  replace("if (ids.length) setTimeout(() => void closeWindowIds(ids), 350);",
    "if (!preserveSender) await scheduleSeoCleanup(meta, {...assignment,tabIds:[...(assignment.tabIds || []),sender?.tab?.id]}, requiresResult).catch(() => {});");
  replace("await closeParallelWorker(runId, goodsKey, null, false);\n  } else if (outcome", "await closeParallelWorker(runId, goodsKey, {tab}, false);\n  } else if (outcome");
  // A mixed or failed marketplace response is already recorded by this point.
  replace("} else if (outcome === 'confirm_needed' && assignment) {\n    await mutateWorkerMeta",
    "} else if (outcome === 'confirm_needed' && assignment) {\n    await scheduleSeoCleanup(meta, {...assignment,tabIds:[...(assignment.tabIds || []),tab.id]}).catch(() => {});\n    await mutateWorkerMeta");
  replace("try { await chrome.windows.remove(workerWindowId); } catch", "try { await chrome.tabs.remove(duplicate.id); } catch", 2);
  replace("await chrome.windows.remove(windowId).catch(() => null);",
    "/* Stopping cannot prove a submit is finished. Keep its exact evidence window. */");
  new Function(source);
  files[worker] = strToU8(source);
  manifest.permissions.push("alarms");
  manifest.version = "0.3.50";
  manifest.action.default_title = "Shopling Market Sender v0.3.50";
  files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  return new Response(Buffer.from(zipSync(files, { level: 0 })), { headers: {
    "content-type": "application/zip", "content-disposition": 'attachment; filename="commerce-os-shopling-market-sender-v0.3.50.zip"',
    "cache-control": "no-store",
  } });
}
