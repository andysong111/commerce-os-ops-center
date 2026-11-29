import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { zipSync } from "fflate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FILES = [
  "manifest.json",
  "content-1688-audit-v013.js",
  "content-1688-recovery-v013.js",
  "content-1688-health.js",
  "content-1688.js",
  "content-ops.js",
  "supplier-detail.js",
  "supplier-shop.mjs",
  "supplier-ops.js",
  "supplier-worker.js",
  "supplier-check.html",
  "supplier-check.js",
  "README.txt",
] as const;

const SELLER_FILES = FILES.filter((name) => name === "manifest.json" || name.startsWith("supplier-"));

export async function GET(request: Request) {
  const sellerOnly = new URL(request.url).searchParams.get("tool") === "supplier";
  try {
    const root = resolve(process.cwd(), "public/keyword-lab-collector");
    const entries: Record<string, Uint8Array> = {};
    for (const name of sellerOnly ? SELLER_FILES : FILES) {
      const source = sellerOnly && name === "manifest.json" ? "supplier-manifest.json" : name;
      const buffer = await readFile(resolve(root, source));
      entries[name] = new Uint8Array(buffer);
    }
    const archive = zipSync(entries, { level: 7 });
    return new Response(Buffer.from(archive), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": sellerOnly
          ? 'attachment; filename="commerce-os-1688-seller-reader-v1.0.0.zip"'
          : 'attachment; filename="commerce-os-keyword-lab-collector-v0.1.4.zip"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return Response.json(
      {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "키워드 실험실 수집기 ZIP을 만들지 못했습니다.",
      },
      { status: 500 },
    );
  }
}
