export const partnerHost = "dosomesaurus-partners.vercel.app";
export const partnerUrl = "https://"+partnerHost+"/partners/products";

export function onPartnerSite(request:Request) {
  return [new URL(request.url).hostname,request.headers.get("host"),request.headers.get("x-forwarded-host")]
    .some(s=>s?.split(",")[0].trim().toLowerCase().split(":")[0].replace(/\.$/,"")===partnerHost);
}
export function allowAccountSite(request:Request) {
  const url=new URL(request.url);
  return onPartnerSite(request) || ["localhost","127.0.0.1"].includes(url.hostname);
}
export function siteAction(request:Request) {
  if(!onPartnerSite(request)) return "ops";
  if(request.headers.has("next-action")) return "deny";
  const read=request.method==="GET" || request.method==="HEAD";
  switch(new URL(request.url).pathname) {
    case "/": return read?"home":"deny";
    case "/partners/products": return read?"allow":"deny";
    case "/api/partner-catalog": return read || request.method==="POST"?"allow":"deny";
    case "/api/partner-account":
    case "/api/partner-account/identity": return request.method==="POST"?"allow":"deny";
    default:return "deny";
  }
}
