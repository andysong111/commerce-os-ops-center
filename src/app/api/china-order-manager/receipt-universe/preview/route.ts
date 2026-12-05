import { receiptOwnerError } from "@/lib/receiptUniverseAuth";
import { readCorrectionPreview } from "@/lib/receiptCorrectionPreviewStore";

export const dynamic = "force-dynamic";
export const maxDuration = 120;
export async function GET(request: Request) {
  const denied = await receiptOwnerError();
  if (denied) return denied;
  const q = new URL(request.url).searchParams;
  const page = Number(q.get("page") ?? 0);
  const revision = q.get("revision");
  if (
    !Number.isSafeInteger(page) ||
    page < 0 ||
    page > 100000 ||
    (revision !== null && !/^[a-f0-9]{64}$/.test(revision))
  )
    return Response.json(
      { message: "조회 조건을 확인하세요." },
      { status: 400 },
    );
  try {
    return Response.json(
      await readCorrectionPreview(
        q.get("draftId"),
        q.get("month"),
        page,
        revision,
      ),
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return Response.json(
      {
        message:
          err instanceof Error
            ? err.message.split("https:")[0].slice(0, 160)
            : "미리보기 조회 실패",
      },
      { status: 409 },
    );
  }
}
