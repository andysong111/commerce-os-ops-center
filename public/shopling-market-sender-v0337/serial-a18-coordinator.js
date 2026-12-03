  async function reserveSerialA18StepV0351(state, step) {
    if (globalThis.ShoplingRecoveryV0343.isDiagnostic(state.runId)) return true;
    const grant = await sendMessage({
      type: "commerce-os-shopling-a18-step-v0351", runId: state.runId, goodsKey: state.task.goodsKey, step,
    });
    return grant?.ok === true;
  }

  async function holdSerialQueueV0351(queue, message) {
    await saveSelectionQueue({ ...queue, status: "confirm_needed", fatalError: message, updatedAt: Date.now() });
  }

  async function selectedCoordinatorTick() {
    if (selectionCoordinating) return;
    selectionCoordinating = true;
    try {
      if ((await storageGet("commerceOsShoplingStopV0343"))["commerceOsShoplingStopV0343"]) return;
      if ((await workerContext()).worker) return;
      if (!isProductListUi()) {
        if (window.top === window && isAdminShell()) await navigateControlToA18ForIntent();
        return;
      }
      if (!(await sendMessage({ type: COORDINATOR_CLAIM_MESSAGE_V0349 }))?.granted) return;
      await activateSelectionIntent();
      const queue = await getSelectionQueue();
      if (!queue || queue.status !== "running") return;
      const pilotKey = "commerceOsShoplingA18PilotV0351";
      const pilot = (await storageGet(pilotKey))[pilotKey];
      if ((queue.activeTasks?.length || queue.launchedJobIds?.length) && !queue.serialA18V0351) {
        return holdSerialQueueV0351(queue, "이전 확장에서 열린 원래 작업창과 결과를 먼저 확인해 주세요.");
      }
      const done = new Set((queue.results || []).map((row) => row.jobId));
      const jobId = queue.jobIds.find((id) => !done.has(id));
      if (!jobId) return finishSelectionQueue(queue);

      const active = queue.serialA18V0351?.task;
      if (active) {
        if (queue.serialA18V0351.jobId !== jobId) {
          return holdSerialQueueV0351(queue, "진행 중 상품과 남은 작업번호가 일치하지 않습니다.");
        }
        const status = await sendMessage({ type: SELECTED_STATUS_MESSAGE, jobId, goodsKeys: [] });
        if (!status?.ok || !Array.isArray(status.rows)) return;
        const row = status.rows.find((entry) => entry.goodsKey === active.goodsKey);
        if (!row) return;
        const receiptKey = "commerceOsShoplingA18StepsV0351:" + queue.batchRunId + ":" + active.goodsKey;
        const receipt = (await storageGet(receiptKey))[receiptKey];
        if ((row.marketStatus === "sent" && receipt?.result) || (row.marketStatus === "already_registered" && !receipt?.register)) {
          // Both the original browser result and the server ledger must agree for a sent row.
          if (pilot?.status === "running") {
            if (!(await sendMessage({ type: "commerce-os-shopling-a18-pilot-v0351", action: "result",
              goodsKey: active.goodsKey, outcome: row.marketStatus }))?.ok) return;
          }
          await saveSelectionQueue({ ...queue, serialA18V0351: {}, activeTasks: [], updatedAt: Date.now() });
          return;
        }
        if (row.marketStatus === "confirm_needed" || row.status === "queued"
          || Date.now() - queue.serialA18V0351.startedAt >= 180000) {
          return holdSerialQueueV0351(queue, "원래 Shopling 작업창의 전송 결과 확인이 필요합니다. 같은 상품을 다시 보내지 않았습니다.");
        }
        return;
      }

      if (pilot?.status !== "automatic" && !(pilot?.status === "armed" && pilot.runId === queue.batchRunId)) return;

      // Use the existing six-code identity check. Open only the first eligible code.
      const claim = await sendMessage({ type: SELECTED_CLAIM_MESSAGE, runId: queue.batchRunId, jobId, excludeGoodsKeys: [] });
      if (!claim?.ok) return holdSerialQueueV0351(queue, text(claim?.message || claim?.error || "마켓전송 대기열 확인 실패"));
      const task = claim.tasks?.[0];
      if (!task) {
        if (claim.summary?.completed) {
          await saveSelectionQueue({
            ...queue, results: [...(queue.results || []), {
              jobId, status: "completed", successCount: Number(claim.summary.successCount || 0), finishedAt: Date.now(),
            }], updatedAt: Date.now(),
          });
        }
        return;
      }
      if (!/^\d{5,9}$/.test(task.goodsKey) || !task.claimEpoch) {
        return holdSerialQueueV0351(queue, "상품번호 또는 원장 점유 기록을 확인할 수 없습니다.");
      }
      // Renew/recheck ownership after the network call and persist before opening anything.
      if (!(await sendMessage({ type: COORDINATOR_CLAIM_MESSAGE_V0349 }))?.granted) return;
      const current = await getSelectionQueue();
      if (current?.status !== "running" || current.batchRunId !== queue.batchRunId || current.serialA18V0351?.task) return;
      const assigned = await saveSelectionQueue({
        ...current, serialA18V0351: { jobId, task, startedAt: Date.now() }, activeTasks: [task], updatedAt: Date.now(),
      });
      await initializeWorkerStates(assigned.batchRunId, [task]);
      // A dropped response leaves this same code in place for readback, never a second open.
      await sendMessage({ type: OPEN_WORKERS_MESSAGE, runId: assigned.batchRunId, tasks: [task] });
    } finally {
      selectionCoordinating = false;
    }
  }
