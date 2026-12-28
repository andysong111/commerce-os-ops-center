import type { Proof } from "@/lib/partnerCatalog";

export const message = (e: unknown) => e instanceof Error && e.name === "Error" ? e.message : "연결을 확인하고 다시 시도해 주세요.";
export const stamp = (value:string) => new Date(value).toLocaleString("ko-KR",{
  timeZone:"Asia/Seoul",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false,
});
export async function account(data:Record<string,unknown>) {
  const r=await fetch("/api/partner-account",{method:"POST",credentials:"same-origin",cache:"no-store",
    headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
  const result=await r.json().catch(()=>null);
  if (!r.ok || !result?.ok) throw Error(result?.message || "로그인 상태를 확인해 주세요.");
  return result as {pending?:boolean;target?:string};
}
export async function request(partner:boolean, data?:Record<string,unknown>|FormData) {
  const headers = new Headers();
  if (partner) headers.set("x-partner-mode","member");
  if (data && !(data instanceof FormData)) headers.set("content-type","application/json");
  const response=await fetch("/api/partner-catalog",{
    method:data?"POST":"GET", credentials:"same-origin", referrerPolicy:"same-origin",
    cache:"no-store",headers,body:data instanceof FormData ? data : JSON.stringify(data),
  });
  if (!response.ok) {
    const body = await response.json().catch(()=>null);
    throw Error(body?.message || "요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  return response;
}
export async function api<T>(partner:boolean,data?:Record<string,unknown>|FormData):Promise<T> {
  return (await request(partner,data)).json();
}
export async function download(partner:boolean,d:Proof) {
  const res=await request(partner,{action:"download",id:d.id});
  const file = await res.blob();
  const anchor=document.createElement("a");
  anchor.href=URL.createObjectURL(file);
  anchor.download=d.model+"_"+d.kind+"."+file.type.split("/")[1];
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(anchor.href),30000);
}
