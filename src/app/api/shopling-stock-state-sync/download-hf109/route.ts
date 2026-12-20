import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { GET as getHf108 } from "../download-hf108/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const base = await getHf108(
    new Request("http://commerce-os.local/api/shopling-stock-state-sync/download-hf108"),
  );
  if (!base.ok) throw Error("HF109_BASE_FAILED");
  const entries = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const m = JSON.parse(strFromU8(entries["manifest.json"]));
  if (m.version !== "0.6.68") throw Error("HF109_BASE_VERSION");
  const dir = path.join(process.cwd(), "public/shopling-stock-state-sync");
  const worker = await readFile(path.join(dir, "market-check-worker.js"), "utf8");
  const ops = await readFile(path.join(dir, "market-check-ops.js"), "utf8");
  const name = m.background.service_worker;
  const bundle = strFromU8(entries[name]) + "\n" + worker;
  new Function(bundle);
  new Function(ops);
  entries[name] = strToU8(bundle);
  entries["market-check-ops.js"] = strToU8(ops);
  m.content_scripts.push({
    matches: ["https://commerce-os-ops-center.vercel.app/*"],
    js: ["market-check-ops.js"],
    run_at: "document_idle",
  });
  m.version = "0.6.69";
  m.name = "Commerce OS · Shopling Stock State Sync HF109";
  m.action.default_title = "Shopling 품절·판매중과 판매글 점검 v0.6.69";
  entries["manifest.json"] = strToU8(JSON.stringify(m, null, 2) + "\n");
  const zip = zipSync(entries, { level: 9, mtime: new Date(2026, 11, 20) });
  const headers = { "cache-control": "no-store" };
  if (new URL(request.url).searchParams.get("verify") === "1")
    return Response.json(
      {
        ok: true,
        version: m.version,
        sha256: createHash("sha256").update(zip).digest("hex"),
        zipBytes: zip.byteLength,
      },
      { headers },
    );
  return new Response(zip, {
    headers: {
      ...headers,
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="commerce-os-shopling-stock-state-v0.6.69-hf109.zip"',
    },
  });
}
