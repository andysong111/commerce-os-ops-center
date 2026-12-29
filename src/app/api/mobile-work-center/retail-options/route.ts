import { mobileWorkCenterConfig, verifyMobileWorkCenterAgent } from "@/lib/mobileWorkCenterAuth";
import { retailStep } from "../../../../../local-agent/src/shopling-toss-store.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function reply(body: unknown, status = 200) {
  return Response.json(body, {status, headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}

// Same PC pairing used by the mobile center. No client-provided owner, database
// credentials, product source data or table/filter expressions are accepted.
export async function POST(request: Request) {
  const cfg = mobileWorkCenterConfig();
  if (!cfg || !verifyMobileWorkCenterAgent(request,cfg.agentToken)) return reply({ok:false},403);
  if (request.headers.get("content-type") !== "application/json" ||
      Number(request.headers.get("content-length") ?? "0") > 8192) return reply({ok:false},400);
  try {
    const text = await request.text();
    if (text.length>8192) return reply({ok:false},400);
    const input=JSON.parse(text);
    const url=process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/$/,"");
    const secret=(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)?.trim();
    if(!url || !secret)return reply({ok:false},503);
    const result = await retailStep({retailOptionsOwnerId:cfg.ownerId,supabaseUploadEnabled:true,retailOptionsRefresh:true,
      supabaseUrl:url,supabaseSecretKey:secret},input);
    return reply(result ?? {pending:false});
  } catch {
    return reply({ok:false},409);
  }
}
