import { isSameOriginOpsRequest } from "@/lib/opsLoginBypass";
import { marketBoard, stockMarketDb, updateMarketBoard } from "@/lib/inventoryStockMarketStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const barcode = (v: unknown) => typeof v === "string" && /^B[A-Z]{1,2}\d+-\d+$/.test(v);
function failure(e: unknown) {
  const code = e instanceof Error ? e.message : "";
  return code === "MARKET_BUSY" || code === "MARKET_STALE"
    ? reply({ ok: false, code }, 409)
    : reply(
        {
          ok: false,
          message:
            code === "MARKET_RANGE"
              ? "기간 내 지시가 많습니다. B코드로 검색하세요."
              : "점검 원장을 불러올 수 없습니다. 기존 전송은 유지됩니다.",
        },
        503,
      );
}

export async function GET(req: Request) {
  if (!isSameOriginOpsRequest(req)) return reply({ ok: false }, 403);
  const b = new URL(req.url).searchParams.get("barcode") || undefined;
  if (b && !barcode(b)) return reply({ ok: false }, 400);
  try {
    return reply({ ok: true, items: await marketBoard(await stockMarketDb(), b) });
  } catch (e) {
    return failure(e);
  }
}

export async function POST(req: Request) {
  if (!isSameOriginOpsRequest(req) || req.headers.get("x-stock-check") !== "1")
    return reply({ ok: false }, 403);
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    Number(req.headers.get("content-length")) > 500000
  )
    return reply({ ok: false }, 400);
  const raw = await req.text();
  if (raw.length > 500000) return reply({ ok: false }, 400);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return reply({ ok: false }, 400);
  }
  if (
    !barcode(body?.barcode) ||
    typeof body.id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(body.id) ||
    !Number.isSafeInteger(body.revision) ||
    body.revision < 0 ||
    !["advance", "mark", "recheck"].includes(body.action)
  )
    return reply({ ok: false }, 400);
  try {
    return reply({ ok: true, item: await updateMarketBoard(await stockMarketDb(), body) });
  } catch (e) {
    return failure(e);
  }
}
