import { randomUUID, timingSafeEqual } from "node:crypto";
import { createSupabaseAdminClient } from "./supabase/admin";
import { mobileWorkCenterConfig } from "./mobileWorkCenterAuth";
import { temporaryOpsIdentity } from "./opsLoginBypass";
import { advance, progress, startWork, type Work } from "./partnerCatalogSync";
import { fresh } from "./partnerCatalogVerify";

export const taskKey = "partner-catalog-refresh";
const table="partner_catalog_state";
type Db=NonNullable<Awaited<ReturnType<typeof createSupabaseAdminClient>>>;
type State = {work:Work|null;revision:string;updated_at:string};
type JobMode="start"|"next"|"scheduled";

function read<T>(result:{error:unknown;data:unknown}) {
  if (result.error) throw Error("DATABASE");
  return result.data as T;
}
export async function catalogAutomation(db:Db,enabled?:boolean) {
  const q=db.from("ops_dispatch_tasks");
  const query = enabled===undefined ? q : q.update({enabled,next_run_at:new Date(Date.now()+60000).toISOString()});
  const records=read<{enabled:boolean}[]>(await query.eq("task_key",taskKey).select("enabled"));
  if (records.length!==1) {
    if (enabled!==undefined) throw Error("DATABASE");
    return false;
  }
  return records[0].enabled;
}
export async function catalogSchedule(db:Db) {
  const row=read<{enabled:boolean;next_run_at:string;last_status:string}|null>(
    await db.from("ops_dispatch_tasks").select("enabled,next_run_at,last_status").eq("task_key",taskKey).maybeSingle());
  return {automatic:row?.enabled===true,nextRun:row?.next_run_at,lastStatus:row?.last_status};
}
export async function runCatalogStep(db:Db,owner:string,mode:JobMode) {
  const automatic=mode==="scheduled";
  if (mode!=="next") read(await db.from(table).upsert({owner_id:owner},{onConflict:"owner_id",ignoreDuplicates:true}).select("revision"));
  const row=read<State|null>(await db.from(table).select("revision,work,updated_at").eq("owner_id",owner).maybeSingle());
  if (!row || mode==="next" && !row.work) throw Error("EXPIRED");
  const restart=mode==="start" || automatic && (!row.work || !fresh(row.work.since));
  if (automatic && !restart && !row.work?.scheduled && Date.now()-Date.parse(row.updated_at)<10*60000) return null;
  const work=restart ? await startWork() : row.work!;
  work.scheduled=automatic;
  const published=restart ? null : await advance(work);
  const status=progress(work);
  const update:Record<string,unknown>={
    revision:randomUUID(), progress:status, updated_at:new Date().toISOString(), work:published ? null : work,
  };
  if (restart) update.models=Array.from(new Map(work.skus.map(s=>[s.model,{model:s.model,title:s.title}])).values())
    .sort((a,b)=>a.model.localeCompare(b.model));
  if (published) update.published={...published,automatic};
  const updated=read<unknown[]>(await db.from(table).update(update).eq("owner_id",owner)
    .eq("revision",row.revision).select("revision"));
  if (updated.length!==1) throw Error("CONFLICT");
  if (published && !automatic) {
    // A completed manual run satisfies the current day's work. Do not immediately
    // re-read all storefronts just because the shared dispatcher was backlogged.
    const due=new Date(Date.parse(work.since)+86400000).toISOString();
    const schedule=await db.from("ops_dispatch_tasks").update({next_run_at:due})
      .eq("task_key",taskKey).eq("enabled",true).lt("next_run_at",due);
    if (schedule.error) console.warn("[partner-catalog] published, next run unchanged");
  }
  return status;
}

// The dispatch lease lasts 300 seconds. Monthly reads can be slow, whereas
// goods, link and storefront checks persist after every bounded batch.
export function continueCatalogScan(step:string,elapsedMs:number) {
  if (step==="월별 주문 확인") return elapsedMs<5_000;
  return elapsedMs<135_000;
}

// Used only by the existing dispatcher. There is no extra external HTTP route or Vercel cron.
export async function scheduledCatalog(request:Request) {
  const key=process.env.CRON_SECRET?.trim();
  const auth=Buffer.from(request.headers.get("authorization") ?? "");
  const expected=Buffer.from("Bearer "+key);
  if (process.env.VERCEL_ENV!=="production" || !key || request.headers.get("x-commerce-ops-task")!==taskKey ||
      request.headers.get("x-commerce-ops-dispatcher")!=="1" || auth.length!==expected.length || !timingSafeEqual(auth,expected))
    return Response.json({ok:false},{status:403});
  const db=await createSupabaseAdminClient();
  if (!db) return Response.json({ok:false,error:"database unavailable"},{status:503});
  const owner=mobileWorkCenterConfig()?.ownerId ?? temporaryOpsIdentity().userId;
  try {
    const started=Date.now();
    for (;;) {
      if (!await catalogAutomation(db)) return Response.json({ok:true,busy:false});
      const status=await runCatalogStep(db,owner,"scheduled");
      if (!status) return Response.json({ok:true,busy:true});
      if (!status.running) return Response.json({ok:true,busy:false,catalogStartedAt:status.since});
      if (!continueCatalogScan(status.step,Date.now()-started))
        return Response.json({ok:true,busy:true,step:status.step,done:status.done,total:status.total});
    }
  } catch(e) {
    const error=e instanceof Error && e.message==="DATABASE" ? "database error" : "상품 갱신 보류";
    return Response.json({ok:false,error},{status:503});
  }
}
