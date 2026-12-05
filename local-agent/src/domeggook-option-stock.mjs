import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const origin = "https://www.domeggook.com";
const post = origin + "/main/mySell/register/my_sellIng.php";

function fail(message) {
  throw Object.assign(new Error(message), { code: "DOMEGGOOK_OPTION_STOCK" });
}

// The seller list embeds single-quoted strings. Decode data only, including escaped apostrophes.
export function parseOptionSource(source) {
  if (typeof source !== "string") return null;
  try { return JSON.parse(source); } catch {}
  try {
    const json = source.replace(/'((?:\\.|[^'\\])*)'/g, (_, token) => {
      if (/\\(?!['"\\/bfnrtu])/.test(token)) throw new Error("Invalid escape");
      return '"' + token.replace(/\\'|\\"|\\\\|"/g, m => m === "\\'" ? "'" : m === '"' ? '\\"' : m) + '"';
    });
    return JSON.parse(json);
  } catch { return null; }
}

function canonical(value, key = "") {
  if (Array.isArray(value) && key !== "changeKey") return value.map(v => canonical(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k], k)]));
  }
  return typeof value === "number" ? String(value) : value;
}

export function optionFingerprint(value) {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

export function planOptionStock(source) {
  const base = parseOptionSource(source);
  if (base?.type !== "combination" || !Array.isArray(base.orgSet) || !Array.isArray(base.set)
    || !base.data || typeof base.data !== "object" || Array.isArray(base.data)) return null;
  const expected = structuredClone(base);
  const codes = [];
  let total = 0;
  for (const [code, row] of Object.entries(expected.data)) {
    if (!/^\d{2,3}(?:_\d{2,3})*$/.test(code) || !row || typeof row.name !== "string" ||
      !/^\d+$/.test(String(row.qty)) || !["0","1","2"].includes(String(row.hid)) || !["0","1"].includes(String(row.dom))) return null;
    if (String(row.hid) !== "0") continue;
    if (String(row.dom) === "1" && Number(row.qty) <= 1000) { codes.push(code); row.qty = 9999; }
    total += Number(row.qty);
  }
  if (!Object.keys(expected.data).length || !Number.isSafeInteger(total)) return null;
  return { codes, total, baseHash: optionFingerprint(base), expectedHash: optionFingerprint(expected), expected };
}

function decodeField(value, charset) {
  const bytes = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "%") {
      const hex = value.slice(i+1,i+3);
      if (!/^[0-9a-f]{2}$/i.test(hex)) throw new Error("Bad form encoding");
      bytes.push(parseInt(hex,16)); i += 2;
    } else { if (ch.charCodeAt(0) > 127) throw new Error("Unencoded form"); bytes.push(ch === "+" ? 32 : ch.charCodeAt(0)); }
  }
  return new TextDecoder(charset, {fatal:true}).decode(Uint8Array.from(bytes));
}

export function matchesOptionRequest(e, frame, itemNo, meta, plan) {
  if (e.frameId !== frame || e.request.url !== post || e.request.method !== "POST") return false;
  try {
    const parts = e.request.postData.split("&").map(part => {
      const split = part.indexOf("=");
      return [part.slice(0,split),decodeField(part.slice(split+1),meta.charset)];
    });
    if (!isDeepStrictEqual(parts.map(([k])=>k).sort(), ["itemNo","itemOptNo","mode","qty","setOpt"])) return false;
    const f = Object.fromEntries(parts);
    return f.mode === "editItemSelOpt" && f.itemNo === itemNo && f.itemOptNo === meta.optionId &&
      f.qty === String(plan.total) && optionFingerprint(JSON.parse(f.setOpt)) === plan.expectedHash;
  } catch {return false;}
}

// Runs inside the owned popup. The site generates the actual save from its option rows.
function inspectEditor({ itemNo, codes, edit, openerUrl }) {
  if (document.readyState !== "complete" || !window.itemCls?.dataSet) return null;
  const f = document.getElementById("editOptFrm");
  const save = document.querySelectorAll('img[onclick="itemCls.endOptSet();"]');
  if (window.opener?.location.href !== openerUrl || f?.method !== "post" || f.target !== "editOptActionFrame" ||
    f.action !== new URL("/main/mySell/register/my_sellIng.php",location.origin).href ||
    f.elements.itemNo?.value !== itemNo || f.elements.mode?.value !== "editItemSelOpt" ||
    !/^\d+$/.test(f.elements.itemOptNo?.value) || save.length !== 1 || itemCls.type !== "combination") throw Error("Unexpected editor");
  const controls = [...document.querySelectorAll('input[name="qty[]"]')];
  const rows = new Map(controls.map(q=>[q.closest("tr").className,q]));
  const model = {type:itemCls.type,optSort:document.querySelector('[name=optSort]:checked')?.value,
    set:itemCls.optsArr,orgSet:itemCls.optsOrgArr,data:itemCls.dataSet};
  if (rows.size !== controls.length || rows.size !== Object.keys(model.data).length) throw Error("Ambiguous option rows");
  for (const [code,q] of rows) {
    const row = model.data[code];
    const sel = q.closest("tr").querySelector('select[name="hid[]"]');
    if (!row || q.value !== String(row.qty) || sel?.value !== String(row.hid) || q.disabled || q.readOnly) throw Error("Option row mismatch");
  }
  if (edit) {
    for (const code of codes) {
      if (!rows.has(code) || +model.data[code].hid !== 0 || +model.data[code].dom !== 1 || +model.data[code].qty > 1000) throw Error("Ineligible option");
      rows.get(code).value = "9999";
    }
    save[0].click();
    return true;
  }
  return { model, optionId:f.elements.itemOptNo.value, charset:document.characterSet };
}

export async function submitOptionStock({ session, connect, ownerId, openerUrl, itemNo, plan, guard, budget }) {
  const popupUrl = origin + "/main/popup/item/popup_itemOptionEditComb.php?no=" + itemNo + "&param=1";
  const before = (await session.send("Target.getTargets")).targetInfos;
  if (before.some(t=>t.url.includes("/main/popup/item/popup_itemOptionEditComb.php"))) fail("기존 옵션 창이 열려 있습니다.");
  const source = JSON.stringify({openerUrl,itemNo});
  const opened = await session.send("Runtime.evaluate",{expression:"("+function({openerUrl,itemNo}) {
    const row=document.getElementById("itemChk"+itemNo)?.closest("tr");
    const buttons=[...(row?.querySelectorAll("span[onclick]")||[])].filter(e=>e.getAttribute("onclick")==="popupItemOptEdit("+itemNo+");" && e.textContent.includes("상품주문옵션 확인/수정"));
    if (location.href!==openerUrl || buttons.length!==1) return false;
    buttons[0].click();return true;
  }.toString()+")("+source+")",returnByValue:true,userGesture:true},budget());
  if (!opened.result?.value) fail("상품번호에 해당하는 옵션 설정 버튼을 확인하지 못했습니다.");
  let tab;
  const stop=Date.now()+budget();
  while(Date.now()<stop && !tab) {
    const all=(await session.send("Target.getTargets")).targetInfos;
    tab=all.find(t=>t.type==="page" && t.openerId===ownerId && t.url===popupUrl && !before.some(b=>b.targetId===t.targetId));
    if(!tab) await wait(150);
  }
  if(!tab) fail("원래 상품에서 열린 옵션 설정 창을 확인하지 못했습니다.");
  try {
    return await connect({id:tab.targetId},async p=>{
      await p.send("Page.enable");
      await p.send("Network.enable",{maxPostDataSize:4_000_000});
      const evaluate=async(edit)=>{
        const r=await p.send("Runtime.evaluate",{expression:"("+inspectEditor.toString()+")("+JSON.stringify({itemNo,codes:plan.codes,edit,openerUrl})+")",returnByValue:true,userGesture:edit},budget());
        if(r.exceptionDetails) fail("옵션의 상품번호·항목·상태를 확인하지 못했습니다.");
        return r.result.value;
      };
      let meta;
      while(Date.now()<stop && !meta){meta=await evaluate(false);if(!meta)await wait(150);}
      if(!meta || optionFingerprint(meta.model)!==plan.baseHash) fail("조회 이후 옵션 구성이나 수량이 변경되었습니다.");
      const tree=(await p.send("Page.getFrameTree")).frameTree;
      const frames=(tree.childFrames||[]).filter(x=>x.frame.name==="editOptActionFrame");
      if(tree.frame.url!==popupUrl || frames.length!==1) fail("옵션 저장 프레임을 확인하지 못했습니다.");
      let sent, status, validationMessage, rejected=false;
      p.on("Fetch.requestPaused",e=>{
        if(!sent && !rejected && e.networkId && matchesOptionRequest(e,frames[0].frame.id,itemNo,meta,plan)){
          sent=e.networkId;
          void p.send("Fetch.continueRequest",{requestId:e.requestId}).catch(()=>{rejected=true;});
        } else {
          rejected=true;void p.send("Fetch.failRequest",{requestId:e.requestId,errorReason:"Aborted"}).catch(()=>{});
        }
      });
      p.on("Network.responseReceived",e=>{if(sent && e.requestId===sent && e.response.url===post) status=e.response.status;});
      p.on("Network.requestWillBeSent",e=>{if(sent && e.requestId===sent && e.redirectResponse?.url===post) status=e.redirectResponse.status;});
      p.on("Page.javascriptDialogOpening",e=>{
        if (!sent && e.type === "alert" && e.url === popupUrl) validationMessage = String(e.message).slice(0,160);
        if(!(e.type==="alert" && sent && e.url===post)) rejected=true;
        void p.send("Page.handleJavaScriptDialog",{accept:false}).catch(()=>{});
      });
      await p.send("Fetch.enable",{patterns:[{urlPattern:"*my_sellIng.php*",requestStage:"Request"}]});
      guard.begin([itemNo],{expectedHash:plan.expectedHash,codes:plan.codes});
      try {
        await evaluate(true);
        const until=Date.now()+budget();
        while(!rejected && status===undefined && Date.now()<until) await wait(100);
        if (validationMessage && !sent) throw Object.assign(new Error(validationMessage), { code:"DOMEGGOOK_OPTION_VALIDATION" });
        if(rejected || !sent || !(status>=200 && status<400)) fail("옵션 저장 요청 또는 응답을 확인하지 못했습니다.");
      } catch(err){if(rejected && !sent)guard.clear();throw err;}
      return status;
    },{timeoutMs:20_000});
  } finally {
    await session.send("Target.closeTarget",{targetId:tab.targetId}).catch(()=>{});
  }
}
