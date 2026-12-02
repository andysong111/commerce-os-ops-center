import { kstDay, monthRange } from "@/lib/bcodeSalesClaims";
import { loadBcodeSalesClaimsMonth } from "@/lib/bcodeSalesClaimsReport";
import { withBcodeProductLabels } from "@/lib/bcodeSalesClaimsLabels";
import {
  DEFAULT_TEMPORARY_OPS_OWNER_EMAIL,
  isOpsLoginTemporarilyDisabled,
  isSameOriginOpsRequest,
} from "@/lib/opsLoginBypass";
import { getOpsCurrentUser } from "@/lib/supabase/currentUser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const localDev =
    process.env.NODE_ENV === "development" &&
    !process.env.VERCEL &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
    isOpsLoginTemporarilyDisabled();
  if (localDev) {
    if (!isSameOriginOpsRequest(request))
      return Response.json(
        { error: "OPS 센터에서 열어 주세요." },
        { status: 403, headers },
      );
  } else {
    const { user } = await getOpsCurrentUser();
    if (!user)
      return Response.json(
        { error: "운영 계정으로 로그인해 주세요." },
        { status: 401, headers },
      );
    const allowed = (
      process.env.OPS_OWNER_EMAILS || DEFAULT_TEMPORARY_OPS_OWNER_EMAIL
    )
      .toLowerCase()
      .split(/[\s,;]+/);
    if (!user.email || !allowed.includes(user.email.toLowerCase()))
      return Response.json(
        { error: "매출 조회 권한이 필요합니다." },
        { status: 403, headers },
      );
  }
  const month = url.searchParams.get("month") || "";
  try {
    monthRange(month, kstDay());
  } catch {
    return Response.json(
      { error: "조회할 기준월을 확인해 주세요." },
      { status: 400, headers },
    );
  }
  try {
    const report = await loadBcodeSalesClaimsMonth(
      month,
      url.searchParams.get("source") === "archive",
    );
    return Response.json(await withBcodeProductLabels(report), { headers });
  } catch (error) {
    const code = error instanceof Error ? error.message.split(":")[0] : "";
    if (code === "ANALYTICS_ARCHIVE_EMPTY")
      return Response.json(
        { error: "이 달의 보관 자료가 없습니다." },
        { status: 404, headers },
      );
    const detail = code.startsWith("ANALYTICS_ARCHIVE")
      ? "분석 자료 저장소의 연결과 초기 설정을 확인해 주세요."
      : code === "ANALYTICS_SOURCE_SHRANK"
        ? "이전 수집보다 원본 건수가 줄어 저장된 자료를 보존했습니다. 원본 조회 범위를 확인해 주세요."
        : code.startsWith("ANALYTICS_") ||
            code === "SHOPLING_ANALYTICS_COUNT_MISMATCH"
          ? "샵플링 응답의 기간·건수·관리번호를 대조하지 못했습니다."
          : "샵플링 조회 연결을 확인한 뒤 다시 시도해 주세요.";
    return Response.json({ error: detail }, { status: 502, headers });
  }
}
