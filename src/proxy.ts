import { type NextRequest, NextResponse } from "next/server";
import { partnerUrl, siteAction } from "@/lib/partnerSite";

export function proxy(request: NextRequest) {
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
  return NextResponse.next();
}

// Scope this proxy to the dedicated hostname. Existing OPS automation stays on its current path.
export const config = {
  matcher: [
    {source: "/((?!_next/static/).*)", has: [{type:"host",value:"dosomesaurus-partners\\.vercel\\.app"}]},
  ],
};
