import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { GET as getHf104 } from "../download-hf104/route";
import { addArchivedPopupProbe, protectSubmittedStockPopup } from "@/lib/shoplingStockHf105Patch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const base = await getHf104(new Request("http://commerce-os.local/api/shopling-stock-state-sync/download-hf104"));
  if (!base.ok) throw new Error("HF105_BASE_DOWNLOAD_FAILED");
  const entries = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(entries["manifest.json"]));
  if (manifest.version !== "0.6.64") throw new Error("HF105_BASE_VERSION_MISMATCH");
  const opsFile = "content-ops-archived-popup.js";
  const scripts = manifest.content_scripts.filter((entry: { js: string[] }) => entry.js.includes("content-ops-v025.js"));
  if (scripts.length !== 1) throw new Error("HF105_OPS_BRIDGE_MISMATCH");
  scripts[0].js.push(opsFile);
  const files = {
    "background-v101.js": protectSubmittedStockPopup(strFromU8(entries["background-v101.js"])),
    "background-v097.js": addArchivedPopupProbe(strFromU8(entries["background-v097.js"])),
    [opsFile]: await readFile(path.join(process.cwd(), "public/shopling-stock-state-sync/content-ops-archived-popup.js"), "utf8"),
  };
  for (const [name, source] of Object.entries(files)) {
    new Function(source);
    entries[name] = strToU8(source);
  }
  manifest.version = "0.6.65";
  manifest.name = "Commerce OS · Shopling Stock State Sync HF105";
  manifest.action.default_title = "Shopling 상품·옵션 상태 전송 v0.6.65";
  entries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2) + "\n");
  const zip = zipSync(entries, { level: 9, mtime: new Date(2026, 11, 2) });
  const headers = { "cache-control": "no-store" };
  if (new URL(request.url).searchParams.get("verify") === "1") return Response.json({
    ok: true, version: manifest.version, sha256: createHash("sha256").update(zip).digest("hex"), zipBytes: zip.byteLength,
  }, { headers });
  return new Response(zip, { headers: { ...headers, "content-type": "application/zip",
    "content-disposition": 'attachment; filename="commerce-os-shopling-stock-state-v0.6.65-hf105.zip"' } });
}
