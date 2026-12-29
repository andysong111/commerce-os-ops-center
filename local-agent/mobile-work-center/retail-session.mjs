// Child of the common Shopling profile lease. Never connects to an open browser.
import {createRequire} from "node:module";
import {createInterface} from "node:readline";
import {join,basename,resolve} from "node:path";
import {createA4} from "../src/shopling-toss-a4.mjs";
import {runRetailPlan} from "../src/shopling-toss.mjs";
const require=createRequire(import.meta.url);
const [driver,packagePath,folder]=process.argv.slice(2);
const account=basename(folder), homeURL="https://kt.shopling.co.kr/main.phtml";
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
const input=lines[Symbol.asyncIterator]();
const send=event=>process.stdout.write(JSON.stringify(event)+"\n");
async function step(event){
  send(event);
  const line=await input.next();
  if(line.done || !line.value || line.value.length>512000)throw Error("queue_unknown");
  return JSON.parse(line.value);
}
async function run(){
  if(!/^[a-z0-9_-]+$/i.test(account)||process.platform!=="win32"||!process.env.LOCALAPPDATA||resolve(folder)!==resolve(process.env.LOCALAPPDATA,"Codex","ShoplingLab",account)||
      basename(driver)!=="shopling_browser.cjs")return "scope_unavailable";
  const {runSession,allowResource}=require(driver);
  const {chromium}=require(packagePath);
  const context=await chromium.launchPersistentContext(join(folder,"profile"),{headless:true,channel:"chrome",
    serviceWorkers:"block",acceptDownloads:false,timeout:18000,
    args:["--disable-sync","--disable-extensions","--disable-background-networking","--disable-notifications"]});
  try {
    if(context.pages().length!==1 || context.pages()[0].url()!=="about:blank")return "busy";
    context.setDefaultTimeout(10000);
    const home=context.pages()[0];
    let warning=false;
    home.on("dialog",d=>{warning=true;return d.dismiss().catch(()=>{});});
    await context.route("**/*",route=>allowResource(route.request())?route.continue():route.abort());
    await home.goto(homeURL,{waitUntil:"domcontentloaded"});
    if(warning || home.url()!==homeURL)return "auth_required";
    const status=await runSession(context,{account,mode:"check",folder,pool:true},null,()=>{},false,home);
    if(status?.state!=="authenticated"||status.account!==account||status.scheduler!=="미사용")return "auth_required";
    const verify=async(page,user)=>!warning && user===account && page===home && page.url()===homeURL &&
      await page.evaluate(id=>document.body.innerText.slice(0,180).match(/\[([a-z0-9_-]+)\]\s*-/i)?.[1]===id,account);
    if(!await verify(home,account))return "identity_mismatch";
    const a4=createA4({dedicated:true,account,context,home,verify,tossPopupAuthorized:true});
    return await runRetailPlan(step,a4) || "idle";
  }finally{await context.close();}
}
try{send({state:await run()});}catch{send({state:"unavailable"});}
finally{lines.close();process.stdin.destroy();}
