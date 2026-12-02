import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = f => readFileSync("public/" + f, "utf8");
const shop = "https://kt.shopling.co.kr";
const list = shop + "/prodlinkage/goods_prod_join_list.phtml";
const popup = shop + "/prodlinkage/goods_mallMdfy_trsmt.phtml";
const result = "https://aapi.shopling.co.kr/prod_a/prod_status_trsmt.phtml";
const tab = (id,url,openerTabId,windowId=id) => ({id, url, openerTabId, windowId, status:"complete"});
function browser(input) {
  const tabs = new Map(input.map(t => [t.id,t]));
  const removed = [], storage = {}, alarm = {};
  let state = null;
  const chrome = {
    tabs: {
      get: async id => tabs.get(id) || Promise.reject(new Error("closed")),
      query: async () => [...tabs.values()],
      remove: async id => { assert.equal(typeof id,"number"); removed.push(id); tabs.delete(id); },
    },
    storage: {local:{get:async key=>({[key]:state})},session: {
      get: async key => key ? {[key]:storage[key]} : {...storage},
      set: async values => Object.assign(storage,values),
      remove: async keys => { for (const key of [keys].flat()) delete storage[key]; },
    }},
    alarms: { onAlarm:{addListener:fn=>{alarm.fire=fn;}}, create:async()=>{} },
    scripting: {executeScript:async ({target})=>[{result:tabs.get(target.tabId)?.done === true}]},
  };
  const env = vm.createContext({chrome,URL,loadActive:async()=>state});
  return {env,tabs,storage,removed,alarm,setActive:v=>{state=v;}};
}
const pause = () => new Promise(resolve=>setImmediate(resolve));
test("stock accepted at loading, mixed market outcomes later, and service worker restart close only owned tabs", async () => {
  const b=browser([tab(1,list),tab(2,popup,1),tab(3,result,2),tab(4,list,undefined,1),tab(5,result,4)]);
  const script=read("shopling-stock-state-sync/owned-window-cleanup.js");
  const record=vm.runInContext(script+"\nstockWindowCleanup.record",b.env);
  const active={job:{jobId:"test"},a21ExecutionWorkerHf76:{ownerKey:"test:test",tabId:1,windowId:1,ownershipPolicy:"HF76_PREPARED_ACK_FRESH_A21_WORKER"}};
  const leg={acceptedPopupTabId:2,evidence:{exactOwnerResultTabId:3,originalSubmitReceipt:{popupTabId:2,receiptKey:"receipt",shoplingSubmitInvoked:true,submitConfirmSeen:true}}};
  await record(active,{...leg,acceptedPopupTabId:99},true);
  assert.equal(Object.keys(b.storage).length,0);
  await record(active,leg,true);await pause();
  assert.deepEqual(b.removed,[]);
  const reopened = vm.createContext({chrome:b.env.chrome,URL,loadActive:b.env.loadActive});
  vm.runInContext(script,reopened);
  b.tabs.get(3).done=true;
  b.setActive({workTabs:{A21_POPUP:{tabId:2}}});
  const tick=async()=>{b.alarm.fire({name:"shopling:accepted-window-cleanup"});await pause();};
  await tick();assert.deepEqual(b.removed,[]);
  b.setActive(null);await tick();await tick();
  assert.deepEqual(b.removed,[3,2,1]);
  assert.deepEqual([...b.tabs.keys()],[4,5]);
  assert.equal(Object.keys(b.storage).length,0);
});
test("price and option cleanup preserves other tabs, reassigned pages and uncertain original submissions",async()=>{
  const source=read("shopling-a21-price-option-resend/background-v020.js");
  for(const mode of ["OPTION","PRICE"]) {
    const b=browser([tab(1,list),tab(2,popup,1),tab(3,result,2),tab(4,popup,undefined,2)]);
    Object.assign(b.env,{isTargetPopup:url=>url===popup,isA21ListNavigationUrl:url=>url===list});
    const clean=vm.runInContext(source.slice(source.indexOf("function isManagedPricePage"),source.indexOf("async function completeJob("))+"\ncloseManaged",b.env);
    const job={mode,workerTabId:1,workerWindowId:1,popupTabId:2,popupWindowId:2,resultTabId:3,submitStarted:true};
    await clean(job);assert.deepEqual(b.removed,[]);
    job.status="SUCCEEDED";job.confirmedResultUrl=result;
    b.tabs.get(3).url=shop+"/orders";
    await clean(job);assert.deepEqual(b.removed,[]);
    b.tabs.get(3).url=result;
    await clean(job);assert.deepEqual(b.removed,[3,2,1]);assert.ok(b.tabs.has(4));
  }
});
test("SEO only closes the cloned worker tree after settled frames, and preserves manual or recovered assignments",async()=>{
  const page=shop+"/prod_a/prod_rgst_trsmt.phtml";
  const b=browser([tab(1,list),tab(2,page,1),tab(4,list,undefined,1),tab(5,page,4)]);
  Object.assign(b.env,{getWorkerMeta:async()=>({}),assignmentArray:()=>[],isShoplingResultUrl:url=>url===page,isAdminControlUrl:()=>true});
  const api=vm.runInContext(read("shopling-market-sender-v0337/owned-window-cleanup.js")+"\n({scheduleSeoCleanup,sweepSeoWindows})",b.env);
  const meta={runId:"r",controlTabId:4,controlWindowId:9},a={goodsKey:"101",rootTabId:1,rootWindowId:1,tabIds:[1,2]};
  await api.scheduleSeoCleanup(meta,a);assert.equal(Object.keys(b.storage).length,0);
  b.storage["seo-owned-root:r:101"]={root:1,window:1,rootUrl:list};
  await api.scheduleSeoCleanup(meta,{...a,serverRecovered:true});assert.equal(Object.keys(b.storage).length,1);
  await api.scheduleSeoCleanup(meta,a);await pause();assert.deepEqual(b.removed,[]);
  b.tabs.get(2).done=true;
  b.tabs.set(6,tab(6,page,1)); // A manual result with the same URL is outside the assignment.
  await api.sweepSeoWindows();assert.deepEqual(b.removed,[]);
  b.tabs.delete(6);await api.sweepSeoWindows();
  assert.deepEqual(b.removed,[2,1]);assert.deepEqual([...b.tabs.keys()],[4,5]);
});
