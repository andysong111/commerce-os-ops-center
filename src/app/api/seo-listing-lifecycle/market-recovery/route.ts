import { requireSeoTitleLedgerContext } from "@/lib/seoTitleLedgerServer";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { monthlyHash, monthlyMonth, monthlyValidateObservation, purchaseRunDraftId } from "@/lib/monthlyPriceCore";
import { loadMonthlyPriceSources } from "@/lib/monthlyPriceSource";
import { readMonthlyLiveProduct, writeMonthlyShoplingPrice } from "@/lib/monthlyPriceShopling";
import { readFixedSellingCosts } from "@/lib/fixedSellingCostStore";
import { registrationMarketPrice } from "@/lib/receiptRegistrationPrice";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response(null, { status: 403 });
  const context = await requireSeoTitleLedgerContext(request);
  if (!context.ok) return context.response;
  const db = await createSupabaseAdminClient();
  if (!db) return Response.json({error:"물갈이 원장 연결 필요"}, {status:503});
  const data = await request.json().catch(() => null);
  if (!data || typeof data !== "object" || !["check","record","reviewRegistrationPrice","saveRegistrationPrice"].includes(data.action) ||
      typeof data.goods_key !== "string" || !/^\d{5,9}$/.test(data.goods_key) ||
      !["도매1","도매2","도매3","도매4","소매1","소매2"].includes(data.profile)) {
    return Response.json({error:"상품 또는 등록 그룹 확인 필요"}, {status:400});
  }
  const owner = context.value.identity.userId;
  const readMember = () => db.from("seo_rotation_registration_registry").select("launch_item_id,product_group_label,market_recovered")
    .eq("owner_id",owner).eq("goods_key",data.goods_key).maybeSingle();
  const member = await readMember();
  if (member.error) return Response.json({error:"등록 원장 조회 실패"}, {status:503});
  const registry = member.data as Record<string,unknown> | null;
  if (registry?.product_group_label !== data.profile) return Response.json({error:"원래 등록 그룹 불일치"}, {status:409});
  if (data.action === "check") return Response.json({ok:true});
  if (data.action === "reviewRegistrationPrice" || data.action === "saveRegistrationPrice") {
    try {
      if (!/^SMALL_\d{5}$/.test(data.market_key)) throw new Error("등록 마켓 확인 필요");
      const observed=monthlyValidateObservation(data.observation,data.goods_key);
      const [source,live]=await Promise.all([loadMonthlyPriceSources(monthlyMonth(data.month),purchaseRunDraftId(data.draft_id)),readMonthlyLiveProduct(data.goods_key)]);
      const item=source.candidates.find(candidate=>candidate.goodsKey===data.goods_key);
      if (!item?.options.length) throw new Error("이 차시 입고 상품과 샵플링 상품 연결을 확인하세요.");
      const fixed=await readFixedSellingCosts(item.options.map(option=>option.barcode));
      const {write,matches}=registrationMarketPrice(item,data.profile,data.market_key,live,observed,new Map(fixed.map(rule=>[rule.barcode,rule.unit_cost_krw])));
      const fingerprint=monthlyHash([source.sourceHash,item.goodsKey,data.profile,write]);
      if (data.action==="saveRegistrationPrice" && !matches) {
        if (fixed.length) throw new Error("고정 판매원가 상품은 기존 계정 가격을 유지합니다. 신규 상품코드의 등록 가격을 확인하세요.");
        if (data.fingerprint!==fingerprint) throw new Error("원가 또는 등록할 가격이 변경되었습니다. 다시 조회하세요.");
        await writeMonthlyShoplingPrice(item.goodsKey,write,true,true);
      }
      return Response.json({ok:true,fingerprint,matches,sellPrice:write.target.sellPrice,consumerPrice:write.target.consumerPrice});
    } catch(e) {
      return Response.json({error:e instanceof Error?e.message:"재등록 가격 확인 필요"},{status:409});
    }
  }
  const fields = ["old_link","new_link","market_login","market_key","market_product","receipt_hash"] as const;
  if (fields.some(k => typeof data[k] !== "string" || !data[k].trim() || data[k].length > 160) ||
      !/^\d+$/.test(data.old_link) || !/^\d+$/.test(data.new_link) || !/^SMALL_\d+$/.test(data.market_key) ||
      !/^[a-f0-9]{64}$/.test(data.receipt_hash) || !Array.isArray(data.bcodes) || !data.bcodes.length ||
      data.bcodes.length>100 || !data.bcodes.every((v:unknown) => typeof v === "string" && /^B[A-Z0-9]+-\d+$/.test(v))) {
    return Response.json({error:"새 마켓 연동 증빙 확인 필요"},{status:400});
  }
  const row = {owner_id:owner,goods_key:data.goods_key,profile:data.profile,bcodes:[...new Set<string>(data.bcodes)].sort(),
    ...Object.fromEntries(fields.map(k=>[k,data[k]]))};
  const written=await db.from("seo_rotation_market_recoveries").upsert(row,{onConflict:"owner_id,goods_key,old_link",ignoreDuplicates:true});
  if(written.error) return Response.json({error:"편입 기록 저장 실패"},{status:503});
  const stored=await db.from("seo_rotation_market_recoveries").select("*").eq("owner_id",owner).eq("goods_key",row.goods_key).eq("old_link",data.old_link).maybeSingle();
  const receipt=stored.data as Record<string,unknown>|null;
  if(stored.error || !receipt) return Response.json({error:"편입 기록 재조회 실패"},{status:503});
  if(Object.entries(row).some(([k,v])=>JSON.stringify(receipt[k])!==JSON.stringify(v))) return Response.json({error:"기존 편입 증빙과 불일치"},{status:409});
  const latest=await readMember();
  const mapped=latest.data as Record<string,unknown>|null;
  if(latest.error || !mapped?.market_recovered) return Response.json({error:"물갈이 대상 재조회 대기"},{status:503});
  return Response.json({ok:true, receiptHash:receipt.receipt_hash, mapped:Boolean(mapped.launch_item_id)});
}
