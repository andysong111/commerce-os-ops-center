import {test} from "node:test";
import assert from "node:assert/strict";
import {canonicalOpsOffer,cardDecision,checkImporter,linkIssue,saurusIssue} from "../src/lib/aiSaurusBulkDetailDiagnostics.ts";
import {validRead,confirmPending,reserveConfirm} from "../src/lib/aiSaurusBulkDetailBackground.ts";
import {readOpsSaurusRelease,reconcileOpsSaurusStatus,verifySaurusFailedRetry} from "../src/lib/aiSaurusBulkDetailProvider.ts";

const base = "https://detail.1688.com/offer/123.html";
const links = [
  [base,""],[base + "?token=private#x",""],["","OPS-LINK-MISSING"],["   ","OPS-LINK-MISSING"],
  ...["http://detail.1688.com/offer/123.html","https://detail.1688.com.evil.invalid/offer/123.html",
    "https://u:p@detail.1688.com/offer/123.html",base+"/","not-a-url","https://detail.1688.com/offer/x.html"].map(url=>[url,"AIS-1688-207"]),
];
const codes = [
  "101","102","103","104","201","202","203","204","205","206","207","208","301","899","901",
].map(code=>"AIS-1688-"+code).concat(["101","102","103","201","202","203","301","302","401","504"].map(code=>"AIS-GEN-"+code));

test("100000 distinct deterministic OPS inputs, no provider calls", () => {
  const phases = ["review","failed","attention","missing","collecting"];
  const versions = ["0.4.66","0.4.64","0.4.67",undefined,""];
  const variants = [code=>code,code=>"  "+code.toLowerCase()+" ",code=>"문의코드 "+code,code=>"내용 미확인 ["+code.toLowerCase()+"]"];
  for (const axis of [codes,links.map(([v])=>v),phases,versions,variants.flatMap(fn=>codes.map(fn))])
    assert.equal(new Set(axis).size,axis.length);
  let count=0;
  for (const code of codes) for (const format of variants) for (const [url,problem] of links)
  for (const actual of versions) {
    const issue = format(code);
    assert.equal(saurusIssue(issue).code,code);
    assert.equal(linkIssue(url),problem);
    assert.equal(canonicalOpsOffer(url),problem ? "" : base);
    let compatible = true;
    try {checkImporter("0.4.66", actual);} catch(e) {compatible=false;assert.equal(e.message,"OPS-VERSION");}
    assert.equal(compatible,actual==="0.4.66");
    for (const phase of phases) for (const job of [false,true]) for (const pending of [false,true]) {
      const result = cardDecision({job,pending,phase,issue,sameVersion:compatible});
      const free = !job && !pending && actual==="0.4.66";
      const sourceOnly = /^AIS-1688-20[12347]$/.test(code);
      assert.equal(result.mode==="review",free && phase==="review");
      assert.equal(result.mode==="resume",free && phase==="missing");
      assert.equal(result.mode==="job",job);
      assert.equal(result.mode==="pending",pending && !job);
      assert.equal(result.advance,job || (free && (phase==="review" || (sourceOnly && ["failed","attention"].includes(phase)))));
      count++;
    }
  }
  assert.equal(count,100000);
});

test("official reports, unknown and old Korean messages never leak the raw source",()=>{
  for (const [message, expected] of [
    ["이 링크에서 제작에 필요한 상품 이미지를 충분히 확보하지 못했습니다.","AIS-1688-202"],
    ["이 링크의 옵션과 상품 이미지를 정확하게 연결하지 못했습니다.","AIS-1688-204"],
    ["구조화된 판매 옵션을 확인하지 못했습니다.","AIS-1688-203"],
    ["1688 로그인이 필요합니다.","AIS-1688-101"],
    ["AI 사우루스 로그인 필요","AIS-GEN-201"],
    ["이 작업은 처음 수집을 시작한 OPS 탭에서 열어 주세요.","AIS-1688-208"],
    ["이미지 부족 AIS-1688-899","AIS-1688-899"],["AIS-1688-2029","OPS-UNKNOWN"],
    ["OPS-VERSION","OPS-VERSION"],["OPS에 로그인해 주세요.","OPS-LOGIN"],
  ]) {
    const result=saurusIssue(message+" ?token=secret");
    assert.equal(result.code,expected);
    assert.doesNotMatch(JSON.stringify(result),/secret/);
  }
  assert.equal(saurusIssue("이미지 부족 AIS-1688-899").title,"원인 미확인");
  assert.equal(saurusIssue("AIS-1688-202").title,"수집 이미지 부족");
  assert.equal(cardDecision({job:false,pending:false,phase:"started",sameVersion:true}).mode,"pending");
});

test("104 keeps the same collection open after a successful login-only check",()=>{
  const generic = saurusIssue("1688 상품 탭에 로그인 상태가 적용되었는지 확인하지 못했습니다. 문의코드 AIS-1688-104");
  assert.equal(generic.code, "AIS-1688-104");
  assert.match(generic.action, /1688 로그인만 확인/);
  assert.match(generic.action, /해당 상품의 수집 창 확인.*로그인 후 다시 수집/);
  assert.doesNotMatch(generic.action, /새로고침/);
  for (const suffix of ["P","G","A","D","L","N","O","R","T","W","C"]) {
    const code = "AIS-1688-104-" + suffix;
    const issue = saurusIssue("로그인 상태가 적용되지 않음 ("+code+") ?token=secret");
    assert.equal(issue.code, code);
    assert.doesNotMatch(JSON.stringify(issue), /secret|token/);
    assert.deepEqual(cardDecision({job:false,pending:false,phase:"attention",issue:code,sameVersion:true}),{mode:"wait",advance:false});
  }
  assert.equal(saurusIssue("AIS-1688-104-PRIVATE").code,"AIS-1688-104");
  assert.equal(saurusIssue("AIS-1688-103").code,"AIS-1688-103");
  assert.doesNotMatch(saurusIssue("AIS-1688-103").action,/다시 수집/);
});

test("review bridge validates nested options and rejects stale or malformed states",()=>{
  const single={ok:true,phase:"review",isSingle:true,single:"단품"};
  assert.ok(validRead(single));
  const group={id:"color",sourceName:"색상",displayName:"색상",values:[{id:"1",sourceName:"白",displayName:"흰색",selected:true}]};
  assert.ok(validRead({...single,isSingle:false,groups:[group]}));
  for(const reply of [null,{}, {...single,phase:"unknown"},{...single,message:{}},{...single,groups:"corrupt"},
    {...single,isSingle:false,groups:[{...group,values:[null]}]}]) assert.equal(validRead(reply),false);
});

test("confirmation marker survives a lost reply and is scoped by attempt",()=>{
  const map = new Map();
  const before=Object.getOwnPropertyDescriptor(globalThis,"localStorage");
  try {
    Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:key=>map.get(key),setItem:(k,v)=>map.set(k,v)}});
    reserveConfirm("a");
    assert.throws(()=>reserveConfirm("a"),/OPS-PENDING/);
    assert.ok(confirmPending("a"));
    assert.ok(!confirmPending("b"));
    assert.deepEqual([...map.values()],["pending"]);
  } finally { if (before) Object.defineProperty(globalThis,"localStorage",before); else delete globalThis.localStorage; }
});

test("a contradictory receipt cannot expire as free or re-launch an attempted job",()=>{
  const item={stage:"running",dispatch:{attempt:"a".repeat(64),startedAt:"2026-12-01T00:00:00Z"}};
  const now=Date.parse("2026-12-31T00:00:00Z");
  const expired=reconcileOpsSaurusStatus(item,{state:"collecting"},now);
  assert.equal(expired.stage,"failed");
  for(const field of ["providerJobId","creditCost","costReceiptId","assetId","hostedUrl"]){
    const status={state:"collecting",[field]:field==="creditCost"?0:"present"};
    assert.throws(()=>reconcileOpsSaurusStatus(item,status,now),/OPS-RECEIPT/);
    assert.throws(()=>verifySaurusFailedRetry(expired,status,now));
  }
  assert.throws(()=>reconcileOpsSaurusStatus({...item,dispatch:{...item.dispatch,providerJobId:"job"}},{state:"collecting"},now),/OPS-RECEIPT/);
});

test("production contract failure reasons, no real provider requests",async t=>{
  let status=401;
  t.mock.method(globalThis,"fetch",async (_url,init)=>{
    assert.equal(init.method,undefined);
    return new Response("bad reply",{status});
  });
  await assert.rejects(readOpsSaurusRelease(),/OPS-PROVIDER-AUTH/);
  status=503;
  await assert.rejects(readOpsSaurusRelease(),/OPS-NETWORK/);
  status=200;
  await assert.rejects(readOpsSaurusRelease(),/OPS-REPLY/);
});
