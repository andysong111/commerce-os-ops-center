import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getOpsCurrentUser } from "@/lib/supabase/currentUser";

type Row = {
  model_number: string;
  profile: string;
  message: string;
  registration_review: { state: string; path?: string; note?: string; marketProduct?: string };
};

export default async function MarketRegistrationReview() {
  const { user } = await getOpsCurrentUser();
  if (!user) return null;
  const admin = await createSupabaseAdminClient();
  if (!admin) return null;
  const result = await admin.from("shopling_market_pipeline_ledger")
    .select("model_number,profile,message,registration_review")
    .eq("owner_id", user.id)
    .in("registration_review->>state", ["link_check", "category_pending", "category_review"])
    .order("completed_at", {ascending:false}).limit(100);
  if (result.error) return <p role="status" className="mb-4 text-sm">온채널·SSG 등록 확인 내역을 불러오지 못했습니다.</p>;
  const rows = (result.data ?? []) as Row[];
  if (!rows.length) return null;
  return (
    <details open className="mb-5 rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm text-slate-900">
      <summary className="cursor-pointer font-bold">온채널·SSG 등록 후 확인 {rows.length}건{rows.length === 100 ? " (최근 100건)" : ""}</summary>
      <p className="my-2">연동 확인이 필요한 상품은 재전송 전에 기존 접수를 확인하세요. 온채널 분류 후보는 자동으로 적용되지 않습니다.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead><tr>{["모델", "마켓", "상태", "샵플링 분류", "확인 내용"].map(t => <th className="p-2" key={t}>{t}</th>)}</tr></thead>
          <tbody>{rows.map((row,i) => {
            const r = row.registration_review;
            return <tr key={i} className="border-t border-amber-200">
              <td className="p-2">{row.model_number}</td>
              <td className="p-2">{row.profile === "도매1" ? "온채널" : "SSG"} {r.marketProduct}</td>
              <td className="whitespace-nowrap p-2">{r.state === "link_check" ? "연동 확인" : r.state === "category_pending" ? "분류 대조 대기" : "분류 검토"}</td>
              <td className="p-2">{r.path || "—"}</td>
              <td className="p-2">{r.note || (r.state === "category_pending" ? "그룹별 전송 완료와 공급사 연결을 기다립니다." : row.message)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </details>
  );
}
