import { readFile } from "node:fs/promises";
import path from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { buildShoplingMarketSerialV0351 } from "@/lib/shoplingMarketSerialV0351";
import { registrationGuardSource, retailWorkerSource } from "@/lib/shoplingRegistrationCoverage";
import { GET as previous } from "../../v0350/download/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const base = await previous();
  if (!base.ok) throw new Error("SEO_A18_BASE_UNAVAILABLE");
  const files = unzipSync(new Uint8Array(await base.arrayBuffer()));
  const [coordinator, resume] = await Promise.all([
    readFile(path.join(process.cwd(), "public/shopling-market-sender-v0337/serial-a18-coordinator.js"), "utf8"),
    readFile(path.join(process.cwd(), "public/shopling-market-sender-v0337/serial-a18-resume.js"), "utf8"),
  ]);
  const sources = Object.fromEntries(
    Object.entries(files).filter(([name]) => name === "popup.html" || /\.(m?js|json|txt)$/.test(name))
      .map(([name, bytes]) => [name, strFromU8(bytes).replaceAll("\r\n", "\n")]),
  );
  const patched = buildShoplingMarketSerialV0351(sources, coordinator, resume);
  patched["content-group-canary.mjs"] = await registrationGuardSource() + patched["content-group-canary.mjs"];
  patched["background-root.mjs"] += "\n" + await retailWorkerSource();
  for (const [name, source] of Object.entries(patched)) files[name] = strToU8(source);

  return new Response(Buffer.from(zipSync(files, { level: 0 })), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="commerce-os-shopling-market-sender-v0.3.51.zip"',
      "cache-control": "no-store",
    },
  });
}
