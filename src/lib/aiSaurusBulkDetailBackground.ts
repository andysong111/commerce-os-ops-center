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
  message?:string; groups?:ReviewGroup[]; single?:string; isSingle?:boolean; ready?:boolean; version?:string;
};
export function backgroundRequest(batch:string,action:string,attempt="",fields:Record<string,unknown>={}):Promise<BackgroundStatus> {
  return new Promise((resolve,reject)=>{
    const id=crypto.randomUUID();
    const cleanup=()=>{window.removeEventListener("message",listen);window.clearTimeout(timeout);};
    const listen=(event:MessageEvent)=>{
      if(event.origin!==location.origin||event.source!==window||event.data?.channel!=="ops-background-reply"||event.data.id!==id)return;
      cleanup();
      const reply=event.data.reply;
      if(reply?.ok) resolve(reply);
      else reject(Error(reply?.message||"Importer에 연결하지 못했습니다."));
    };
    const timeout=window.setTimeout(()=>{cleanup();reject(Error("AI 사우루스 Importer 0.4.64 이상을 연결하고 OPS 탭을 새로고침해 주세요."));},action==="ping"?2500:10000);
    window.addEventListener("message",listen);
    window.postMessage({channel:"ops-background-request",id,batch,action,attempt,...fields},location.origin);
  });
}
