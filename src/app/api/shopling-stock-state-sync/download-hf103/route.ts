import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { GET as getHf102 } from "../download-hf102/route";
import { patchReceiptPopupHandoff, protectReceiptListClick } from "@/lib/shoplingStockHf103Patch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const base = await getHf102(new Request("http://commerce-os.local/api/shopling-stock-state-sync/download-hf102"));
  if (!base.ok) throw new Error("HF103_BASE_DOWNLOAD_FAILED");
  const entries = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(entries["manifest.json"]));
  if (manifest.version !== "0.6.62") throw new Error("HF103_BASE_VERSION_MISMATCH");
  const files = {
    "background-v095.js": patchReceiptPopupHandoff(strFromU8(entries["background-v095.js"])),
    "background-v053.js": protectReceiptListClick(strFromU8(entries["background-v053.js"]), false),
    "background-v056.js": protectReceiptListClick(strFromU8(entries["background-v056.js"]), true),
  };
  for (const [name, source] of Object.entries(files)) {
    new Function(source);
    entries[name] = strToU8(source);
  }
  manifest.version = "0.6.63";
  manifest.name = "Commerce OS · Shopling Stock State Sync HF103";
  manifest.action.default_title = "Shopling 상품·옵션 상태 전송 v0.6.63";
  entries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2) + "\n");
  const zip = zipSync(entries, { level: 9, mtime: new Date(2026, 11, 1) });
  const headers = { "cache-control": "no-store" };
  if (new URL(request.url).searchParams.get("verify") === "1") return Response.json({
    ok: true, version: manifest.version, sha256: createHash("sha256").update(zip).digest("hex"), zipBytes: zip.byteLength,
  }, { headers });
  return new Response(zip, { headers: { ...headers, "content-type": "application/zip",
    "content-disposition": 'attachment; filename="commerce-os-shopling-stock-state-v0.6.63-hf103.zip"' } });
}
