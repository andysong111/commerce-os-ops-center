import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

test("the built server isolates the partner hostname before dispatching OPS pages and APIs", {timeout:45000}, async t=>{
  const server=createServer().listen(0,"127.0.0.1");
  await once(server,"listening");
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  const child=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],{
    windowsHide:true,stdio:["ignore","ignore","inherit"],
    env:{...process.env,NEXT_TELEMETRY_DISABLED:"1",OPS_LOGIN_DISABLED:"1"},
  });
  t.after(()=>{child.kill()});
  const read=(path,host="dosomesaurus-partners.vercel.app")=>new Promise((resolve,reject)=>{
    const r=request({hostname:"127.0.0.1",port,path,headers:{Host:host},timeout:5000},res=>{
      res.resume();resolve({status:res.statusCode,location:res.headers.location});
    });
    r.on("timeout",()=>r.destroy(Error("time limit")));
    r.on("error",reject);r.end();
  });
  let home;
  for(let attempt=0;attempt<60;attempt++){
    try {home=await read("/");break} catch {await sleep(250)}
  }
  assert.equal(home?.status,307);
  assert.equal(home.location,"https://dosomesaurus-partners.vercel.app/partners/products");
  for (const path of ["/partner-catalog","/api/cron/ops-dispatcher","/login","/api/other","/api/partner-account/identity"]) {
    assert.equal((await read(path)).status,404,path);
  }
  assert.equal((await read("/partners/products")).status,200);
  assert.equal((await read("/api/partner-catalog")).status,403);
  assert.equal((await read("/partner-catalog","127.0.0.1")).status,200);
});
