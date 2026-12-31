export type ReviewGroup = {
  id: string; sourceName: string; displayName: string; random: boolean; color: boolean; optional?: boolean;
  values: { id: string; sourceName: string; displayName: string; selected: boolean; imageUrl: string }[];
};
export type ReviewDraft = {
  groups: {id: string; displayName: string; random: boolean; values: {id:string; displayName:string; selected:boolean}[]}[];
  single: string;
};
export function reviewDraft(groups: ReviewGroup[], single: string): ReviewDraft {
  return {groups:groups.map(({id,displayName,random,values})=>({id,displayName,random,
    values:values.map(({id,displayName,selected})=>({id,displayName,selected}))})),single};
}
export type BackgroundStatus = {
  ok:boolean; phase:"missing"|"collecting"|"attention"|"failed"|"review"|"started";
  bridgeUnavailable?:boolean; slow?:boolean; refreshIssue?:string; message?:string; groups?:ReviewGroup[]; single?:string; isSingle?:boolean; ready?:boolean; version?:string;
};
export function validRead(reply:BackgroundStatus) {
  if (!reply || reply.ok !== true || !["missing","collecting","attention","failed","review","started"].includes(reply.phase)) return false;
  if (reply.message !== undefined && typeof reply.message !== "string") return false;
  if (reply.phase !== "review") return true;
  const groups = reply.groups ?? [];
  return typeof reply.isSingle === "boolean" && (reply.single === undefined || typeof reply.single === "string") &&
    Array.isArray(groups) && (reply.isSingle ? groups.length === 0 : groups.length > 0) &&
    groups.every(g => g && typeof g.id === "string" && typeof g.sourceName === "string" &&
      typeof g.displayName === "string" && Array.isArray(g.values) &&
      g.values.every(v => v && typeof v.id === "string" && typeof v.sourceName === "string" &&
        typeof v.displayName === "string" && typeof v.selected === "boolean"));
}
// Keep only a per-attempt marker. Neither the signed launch nor the operator's inputs go to localStorage.
export function confirmPending(attempt:string) {
  try { return localStorage.getItem("ops-saurus-confirm:" + attempt) === "pending"; }
  catch { return true; }
}
export function reserveConfirm(attempt:string) {
  if (confirmPending(attempt)) throw Error("OPS-PENDING");
  try { localStorage.setItem("ops-saurus-confirm:" + attempt,"pending"); }
  catch { throw Error("OPS-STORAGE"); }
}
export function backgroundRequest(batch:string,action:string,attempt="",fields:Record<string,unknown>={}):Promise<BackgroundStatus> {
  return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    let settle:number | undefined;
    const cleanup=()=>{window.removeEventListener("message",listen);window.clearTimeout(timeout);window.clearTimeout(settle);};
    const listen=(event:MessageEvent)=>{
      if(event.origin!==location.origin||event.source!==window||event.data?.channel!=="ops-background-reply"||event.data.id!==id)return;
      const reply=event.data.reply;
      // Every active copy receives the same request. Don't pick a random winner for an immediate double reply.
      if (action === "ping") {
        if (settle !== undefined) { cleanup(); reject(Error("OPS-MULTIPLE")); return; }
        if (reply?.ok === true) {
          window.clearTimeout(timeout);
          settle=window.setTimeout(()=>{cleanup();resolve(reply);},200);
          return;
        }
      }
      cleanup();
      if (reply?.errorCode && typeof reply.errorCode === "string") reply.message = reply.errorCode;
      if(reply?.ok === true) {
        if (action === "read" && !validRead(reply)) return reject(Error("OPS-REPLY"));
        resolve(reply);
      } else reject(Error(reply?.errorCode || reply?.message || "Importer에 연결하지 못했습니다."));
    };
    const timeout=window.setTimeout(()=>{cleanup();reject(Error("AIS-1688-301"));},action==="ping"?2500:10000);
    window.addEventListener("message",listen);
    window.postMessage({channel:"ops-background-request",id,batch,action,attempt,...fields},location.origin);
  });
}
