// The native submit listener may have recorded the receipt while the explicit
// handoff is still probing. Let the original result watcher finish that leg.
export function patchReceiptPopupHandoff(source: string) {
  const start = source.indexOf("async function explicitPopupHandoffHf92(input)");
  const end = source.indexOf("function scheduleHf84", start);
  if (start < 0 || end <= start) throw new Error("HF103_HANDOFF_MISSING");
  let body = source.slice(start, end);
  function insert(marker: string, prefix: string) {
    if (body.split(marker).length !== 2) throw new Error("HF103_HANDOFF_CHECKPOINT_MISMATCH");
    body = body.replace(marker, prefix + "\n" + marker);
  }
  insert("    const popup = await chrome.tabs.get", `    function submitted(state) {
      if (state?.status !== "RUNNING" || state.job?.jobId !== jobId) return null;
      const r = state.lastMileReceiptHf84;
      if (!r?.shoplingSubmitInvoked || r.popupTabId !== popupTabId) return null;
      const key = receiptKeyHf84(state);
      const binding = state.a21PopupOwnershipHf81;
      const frame = state.workTabs?.A21_POPUP;
      if (state.stage !== "WAIT_A21_RESULT" || r.receiptKey !== key || r.assignmentOwnerKey !== key ||
          binding?.assignmentOwnerKey !== key || binding.claimedTabId !== popupTabId ||
          binding.listTabId !== state.workTabs?.A21_LIST?.tabId || !Number.isInteger(binding.listTabId) ||
          frame?.tabId !== popupTabId || !Number.isInteger(r.popupFrameId) || r.popupFrameId < 0 ||
          frame.frameId !== r.popupFrameId || (binding.claimedFrameId != null && binding.claimedFrameId !== r.popupFrameId) ||
          r.goodsKeyQuery !== batchQueryHf84(state) || r.productKind !== state.job.productKind ||
          r.desiredStatus !== state.job.desiredStatus || r.submitDispatchMethod !== "ORIGINAL_SHOPLING_FUNCTION" ||
          r.submitControlVerified !== true || r.submitConfirmSeen !== true || r.targetChecked !== true || r.topChecked !== true)
        return {ok:false, code:"HF103_ORIGINAL_SUBMIT_BINDING_UNCERTAIN", message:"기존 송신 기록의 팝업 연결 확인 필요"};
      return {ok:true, accepted:true, committed:true, code:"HF103_ORIGINAL_SUBMIT_ALREADY_RECORDED",
        popupTabId, popupFrameId:r.popupFrameId, receipt:r};
    }
    const initialSubmit = submitted(active);
    if (initialSubmit) return initialSubmit;`);
  for (const marker of ["        return { ok: false, code: \"HF92_EXACT_POPUP_DISAPPEARED\"", "      return { ok: false, code: \"HF92_EXACT_POPUP_NOT_FOUND\""]) {
    insert(marker, "        const original = submitted(await loadActive().catch(() => null));\n        if (original) return original;");
  }
  insert("      const currentPopup = await chrome.tabs.get", "      const original = submitted(active);\n      if (original) return original;");
  insert("        let ownershipHf96 =", "        const original = submitted(latest);\n        if (original) return original;");
  return source.slice(0, start) + body + source.slice(end);
}

export function protectReceiptListClick(source: string, single: boolean) {
  const marker = single ? "          latest.singleA21CanonicalStage = `SINGLE_LIST_RETRY_" : "    active.a21CanonicalStage = `LIST_RETRY_";
  if (source.split(marker).length !== 2) throw new Error("HF103_LIST_CHECKPOINT_MISMATCH");
  // A user may close the popup or the original list target can detach. Neither
  // event proves the click failed. The normal timeout retains the job for review.
  const guard = single ? '          if (String(latest.job?.jobId).startsWith("receipt-onsale:")) return;'
    : '    if (String(active.job?.jobId).startsWith("receipt-onsale:")) return active;';
  let result = source.replace(marker, guard + "\n" + marker);
  if (!single) {
    const afterReset = 'active = await resetStaleCanonicalOpening(active, "dispatch");';
    if (result.split(afterReset).length !== 2) throw new Error("HF103_OPTION_DISPATCH_CHECKPOINT_MISMATCH");
    result = result.replace(afterReset, afterReset + '\n    if (String(active.job?.jobId).startsWith("receipt-onsale:") && active.a21CanonicalStage === "POPUP_OPENING") return true;');
  }
  return result;
}
