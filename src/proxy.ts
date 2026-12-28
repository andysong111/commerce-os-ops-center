import { type NextRequest, NextResponse } from "next/server";
import { partnerUrl, siteAction } from "@/lib/partnerSite";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  const action = siteAction(request);
  if (action === "home") return NextResponse.redirect(partnerUrl);
  if (action === "deny") return new NextResponse(null, {status:404});
  if (action === "allow") {
    const response = NextResponse.next();
    response.headers.set("Cache-Control","private, no-store");
    response.headers.set("Referrer-Policy","no-referrer");
    response.headers.set("Content-Security-Policy","frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    return response;
  }
  return updateSession(request);
}

// A single entry point beside src/app for both the production and webpack builds.
export const config = {
  matcher: [
    {source: "/((?!_next/static/).*)", has: [{type:"host",value:"dosomesaurus-partners\\.vercel\\.app"}]},
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
