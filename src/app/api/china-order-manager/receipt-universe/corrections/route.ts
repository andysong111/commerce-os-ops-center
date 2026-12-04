import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { readReceiptCorrections } from "@/lib/receiptUniverseCorrectionStore";
import { correctionFilters } from "@/lib/receiptUniverseCorrections";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function GET(request: Request) {
  const denied = await receiptOwnerError();
  if (denied) return denied;
  const q = new URL(request.url).searchParams,
    filter = correctionFilters.find((f) => f === (q.get("filter") ?? "전체"));
  const page = Number(q.get("page") ?? 0),
    search = q.get("q") ?? "";
  if (
    !filter ||
    !Number.isSafeInteger(page) ||
    page < 0 ||
    page > 100000 ||
    search.length > 120
  )
    return Response.json(
      { message: "수정 대상 조회 조건을 확인하세요." },
      { status: 400 },
    );
  try {
    return Response.json(
      await readReceiptCorrections(
        q.get("draftId"),
        q.get("month"),
        filter,
        search,
        page,
      ),
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        message:
          error instanceof Error
            ? error.message.split("https:")[0].slice(0, 160)
            : "수정 대상 조회 실패",
      },
      { status: 409 },
    );
  }
}
