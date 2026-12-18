import { createHash } from "node:crypto";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { GET as getHf107 } from "../download-hf107/route";
import { patchStockMultiSearch } from "@/lib/shoplingStockHf108Patch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const base = await getHf107(new Request("http://commerce-os.local/api/shopling-stock-state-sync/download-hf107"));
  if (!base.ok) throw new Error("HF108_BASE_DOWNLOAD_FAILED");
  const entries = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(entries["manifest.json"]));
  if (manifest.version !== "0.6.67") throw new Error("HF108_BASE_VERSION_MISMATCH");
  // The worker can inject earlier filenames when an A21 frame is recreated.
  for (const version of ["014", "015", "019", "020"]) {
    const name = `content-a21-canonical-v${version}.js`;
    const source = patchStockMultiSearch(strFromU8(entries[name]));
    new Function(source);
    entries[name] = strToU8(source);
  }
  manifest.version = "0.6.68";
  manifest.name = "Commerce OS · Shopling Stock State Sync HF108";
  manifest.action.default_title = "Shopling 상품·옵션 상태 전송 v0.6.68";
  entries["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2) + "\n");
  const zip = zipSync(entries, { level: 9, mtime: new Date(2026, 11, 18) });
  const headers = { "cache-control": "no-store" };
  if (new URL(request.url).searchParams.get("verify") === "1") return Response.json({
    ok: true, version: manifest.version, sha256: createHash("sha256").update(zip).digest("hex"), zipBytes: zip.byteLength,
  }, { headers });
  return new Response(zip, { headers: { ...headers, "content-type": "application/zip",
    "content-disposition": 'attachment; filename="commerce-os-shopling-stock-state-v0.6.68-hf108.zip"' } });
}
