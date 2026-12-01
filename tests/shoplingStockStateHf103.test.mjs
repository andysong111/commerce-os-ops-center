import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { strFromU8, unzipSync } from "fflate";
import { patchHf89BackgroundHf84ExplicitHandoff } from "../src/lib/shoplingStockHf89Patch.ts";
import { patchHf92ExactPopupDirectCommit } from "../src/lib/shoplingStockHf92Patch.ts";
import { patchHf96SameAssignmentPopupRearm } from "../src/lib/shoplingStockHf96Patch.ts";
import { patchHf100InitialPopupOwnerReconciliation } from "../src/lib/shoplingStockHf100Patch.ts";
import { patchHf101InFlightInitialOwnerSnapshot } from "../src/lib/shoplingStockHf101Patch.ts";
import { patchReceiptPopupHandoff, protectReceiptListClick } from "../src/lib/shoplingStockHf103Patch.ts";

const fixture=unzipSync(await readFile("public/shopling-stock-state-sync/fixtures/commerce-os-shopling-stock-state-v0.6.48-hf85.zip"));
const source=[patchHf89BackgroundHf84ExplicitHandoff,patchHf92ExactPopupDirectCommit,patchHf96SameAssignmentPopupRearm,
  patchHf100InitialPopupOwnerReconciliation,patchHf101InFlightInitialOwnerSnapshot,patchReceiptPopupHandoff]
  .reduce((s,patch)=>patch(s),strFromU8(fixture["background-v095.js"]));
const handoff=source.slice(source.indexOf("globalThis.__commerceOsHf84ExplicitPopupHandoff ="),source.indexOf("function scheduleHf84",source.indexOf("async function explicitPopupHandoffHf92")));

test("BAC2-1 original submit survives popup disappearance without a second click or completing the parent lane",async()=>{
  for(const mode of ["recorded","recorded-while-tab-closed","wrong-frame","wrong-group","no-receipt"]){
    const jobId="receipt-onsale:receipt:BAC2-1/a21/0/0",query="119694,119695",popupTabId=99;
    const key=[jobId,jobId,"OPTION",query].join(":");
    const receipt={receiptKey:key,assignmentOwnerKey:key,goodsKeyQuery:query,popupTabId,popupFrameId:mode==="wrong-frame"?4:0,
      desiredStatus:"ON_SALE",productKind:"OPTION",shoplingSubmitInvoked:true,submitControlVerified:true,submitConfirmSeen:true,
      targetChecked:true,topChecked:true,submitDispatchMethod:"ORIGINAL_SHOPLING_FUNCTION"};
    if(mode==="wrong-group")receipt.receiptKey=key.replaceAll("/0/0","/1/0");
    const active={status:"RUNNING",stage:"WAIT_A21_RESULT",job:{jobId,productKind:"OPTION",desiredStatus:"ON_SALE"},
      a21PopupOwnershipHf81:{claimedTabId:popupTabId,listTabId:42,claimedFrameId:0,assignmentOwnerKey:key},
      workTabs:{A21_LIST:{tabId:42},A21_POPUP:{tabId:popupTabId,frameId:0}},
      lastMileReceiptHf84:mode==="no-receipt"||mode==="recorded-while-tab-closed"?null:receipt};
    let clicks=0;
    const ctx=vm.createContext({loadActive:async()=>active,receiptKeyHf84:()=>key,batchQueryHf84:()=>query,
      chrome:{tabs:{get:async()=>{if(mode==="recorded-while-tab-closed")active.lastMileReceiptHf84=receipt;return null}},
        scripting:{executeScript:()=>{clicks++;throw Error("unexpected script")}}}});
    vm.runInContext(handoff,ctx);
    const result=await ctx.__commerceOsHf84ExplicitPopupHandoff({jobId,popupTabId});
    assert.equal(result.ok,mode.startsWith("recorded"));assert.equal(clicks,0);
    assert.equal(active.stage,"WAIT_A21_RESULT");assert.equal(result.stockPlanComplete,undefined);
  }
});

test("receipt list timers preserve popup-opening ownership when discovery is late or absent",async()=>{
  const patched=protectReceiptListClick(strFromU8(fixture["background-v053.js"]),false);
  const fn=patched.slice(patched.indexOf("async function resetStaleCanonicalOpening"),patched.indexOf("async function dispatchCanonicalList"));
  const ctx=vm.createContext({isCanonicalA21:()=>true,POPUP_MATCH:[],chrome:{tabs:{query:async()=>[]}}});
  vm.runInContext(fn,ctx);
  const active={job:{jobId:"receipt-onsale:receipt:BAC1-3"},a21CanonicalStage:"POPUP_OPENING",stageStartedAt:1};
  assert.equal(await ctx.resetStaleCanonicalOpening(active,"popupOpeningTimer"),active);
  assert.equal(active.a21CanonicalStage,"POPUP_OPENING");
  new Function(patched);
  new Function(protectReceiptListClick(strFromU8(fixture["background-v056.js"]),true));
});
