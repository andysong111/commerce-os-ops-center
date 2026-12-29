import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createInterface} from "node:readline";
const endpoint="https://commerce-os-ops-center.vercel.app";
const runner=fileURLToPath(new URL("./retail-lease.py",import.meta.url));
const worker=fileURLToPath(new URL("./retail-session.mjs",import.meta.url));
const commands=["claim","authorize","finish"];

// Keep the paired mobile credential in the parent. The leased child receives
// only an upload plan and stage acknowledgements over its private pipes.
async function runLease(step){
  const proc=spawn("python.exe",["-I","-B","-X","utf8",runner,process.execPath,worker],{
    windowsHide:true,stdio:["pipe","pipe","ignore"],cwd:fileURLToPath(new URL(".",import.meta.url))});
  const finished=new Promise(resolve=>{
    proc.once("error",()=>resolve(false));proc.once("exit",code=>resolve(code===0));
  });
  proc.stdin.on("error",()=>{});
  let index=0,status="unavailable";
  try{
    for await(const line of createInterface({input:proc.stdout})){
      if(!line||line.length>8192)break;
      const data=JSON.parse(line);
      if(data?.state){status=data.state;break;}
      if(index===1 && data.op==="finish")index++;
      if(index>=commands.length || data.op!==commands[index++])break;
      const result=await step(data);
      proc.stdin.write(JSON.stringify(result)+"\n");
    }
  }finally{proc.stdin.end();}
  return (await finished)?status:"unavailable";
}
export async function pollRetailOptions(config,request=fetch,launch=runLease){
  if(config.allowBusiness!==true || !config.agentToken || new URL(config.endpoint).origin!==endpoint)return;
  const step=async input=>{
    const res=await request(endpoint+"/api/mobile-work-center/retail-options",{
      method:"POST",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{Authorization:"Bearer "+config.agentToken,"Content-Type":"application/json"},body:JSON.stringify(input)});
    if(!res.ok)throw Error("retail_queue_unavailable");
    const body=await res.json();
    if(body?.ok===false)throw Error("retail_queue_rejected");
    return body;
  };
  const pending=await step({op:"pending"});
  if(pending?.pending!==true)return;
  return launch(step);
}
