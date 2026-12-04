import { randomUUID } from "node:crypto";
import { buildMonthlyPricePlan, monthlyValidateObservation, monthlyLiveProduct, monthlyMallPrices, assertMonthlyWritePreimage, assertMonthlyPendingOptionPreimage, verifyMonthlyPricePlan, resolveMonthlyPriceGroup, monthlyRecord, MONTHLY_PRICE_POLICY } from "@/lib/monthlyPriceCore";
import { assertMonthlyEvidenceUnchanged } from "@/lib/monthlyPriceSource";
import { assertReceivedOptionsTransmitted } from "@/lib/receiptOnSaleStore";
import { loadShoplingProductGroupsByGoodsKey } from "@/lib/shopling/shoplingProductGroupRegistry";
import { ensureMonthlyShoplingSaleStatus, readMonthlyLiveProduct, writeMonthlyShoplingPrice } from "@/lib/monthlyPriceShopling";
import { withMonthlyPriceItem, saveMonthlyPriceItem, auditMonthlyPrice, type MonthlyPriceItem } from "@/lib/monthlyPriceStore";

function code(error: unknown) {
  const raw = error instanceof Error ? error.message.split(":", 1)[0] : "";
  return /^[A-Z][A-Z0-9_]+$/.test(raw) ? raw : "MONTHLY_PRICE_OPERATION_FAILED";
}
function validId(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) throw new Error("MONTHLY_PRICE_ID_INVALID");
  return value;
}
const RETIRE_RELIST_CONFIRMATION = "CONFIRM_DELETED_LEGACY_LISTING_RETIREMENT";
const RETIRED_RELIST_RESULT = "LEGACY_RELIST_RETIRED_AFTER_DELETION";
function deletedRelistEvidence(rows: Record<string, unknown>[], goodsKey: string) {
  if (rows.length === 0) {
    return { kind: "ZERO_ROWS", rowCount: 0, saleStatuses: [] as string[] };
  }
  const saleStatuses = [...new Set(rows.map((row) => String(row.sale_status ?? "").normalize("NFKC").trim().toUpperCase()))];
  const exactDeletedTombstone = rows.every((row) =>
    String(row.goods_key ?? "").trim() === goodsKey &&
    ["Z", "DELETE", "DELETED", "삭제"].includes(String(row.sale_status ?? "").normalize("NFKC").trim().toUpperCase())
  );
  return exactDeletedTombstone
    ? { kind: "API_TOMBSTONE_Z", rowCount: rows.length, saleStatuses }
    : null;
}
function response(item: MonthlyPriceItem) {
  return { id: item.id, state: item.state, fixedPriceCodes: item.fixed_price_codes ?? [], errorCode: item.error_code, writeIndex: item.write_index, transmission: item.transmission, plan: item.plan };
}
async function resolveCurrentGroup(item: MonthlyPriceItem, observation: unknown) {
  const registered = (await loadShoplingProductGroupsByGoodsKey([item.goods_key])).get(item.goods_key) ?? null;
  const observed = monthlyValidateObservation(observation, item.goods_key);
  const live = await readMonthlyLiveProduct(item.goods_key);
  const candidateGroup = item.candidate.productGroup;
  if (registered && candidateGroup && registered !== candidateGroup) {
    throw new Error("MONTHLY_PRICE_GROUP_CHANGED");
  }
  return {
    observed,
    live,
    registered,
    resolution: resolveMonthlyPriceGroup(item.candidate, live, observed, registered),
  };
}
export async function monthlyPriceItemAction(payload: Record<string, unknown>) {
  const itemId = validId(payload.itemId), runId = validId(payload.runId), action = String(payload.action);
  return withMonthlyPriceItem(itemId, runId, async (item, run) => {
    if (item.state === "HELD" && item.fixed_price_codes?.length) return response(item);
    if (action === "prepare") {
      if (item.state !== "QUEUED") return response(item);
      try {
        await assertMonthlyEvidenceUnchanged(run.source_snapshot.evidenceVersion, run.source_snapshot);
        const { observed, live, resolution } = await resolveCurrentGroup(item, payload.observation);
        if (!resolution.group || resolution.source === "UNRESOLVED") {
          item.plan = null;
          item.state = "HELD";
          item.error_code = null;
          await auditMonthlyPrice(item, "LEGACY_GROUP_UNRESOLVED_HELD", {
            policy: MONTHLY_PRICE_POLICY,
            sourceHash: run.source_hash,
            action: "KEEP_CURRENT_PRICE",
          });
          return response(item);
        }
        const effectiveCandidate = {
          ...item.candidate,
          productGroup: resolution.group,
          reason: item.candidate.reason === "MONTHLY_PRICE_GROUP_REQUIRED" ? null : item.candidate.reason,
        };
        item.plan = buildMonthlyPricePlan(
          effectiveCandidate,
          live,
          observed,
          resolution.source === "EXACT"
            ? { groupResolution: "EXACT" }
            : {
                groupResolution: resolution.source,
                restrictMallKeys: observed.rows.map((row) => row.mallKey),
              },
        );
        item.state = item.plan.writes.length ? "PREPARED" : run.source_snapshot.draftId && item.plan.targets.length ? "VERIFY_PENDING" : "HELD";
        item.error_code = null;
        await auditMonthlyPrice(item, "PREFLIGHT", {
          policy: MONTHLY_PRICE_POLICY,
          sourceHash: run.source_hash,
          groupResolution: resolution.source,
          plan: item.plan,
        });
      } catch (error) {
        item.state = "BLOCKED"; item.error_code = code(error);
      }
    } else if (action === "write") {
      if (item.state === "WRITING" || item.state === "UNCERTAIN") return response(item);
      if (item.state !== "PREPARED" || !item.plan || item.plan.policy !== MONTHLY_PRICE_POLICY) return response(item);
      const write = item.plan.writes[item.write_index];
      const allowDecrease = Boolean(run.source_snapshot.draftId) && item.candidate.pricingBasis === "RECEIVED_COST" && item.plan.pricingBasis === "RECEIVED_COST";
      if (!write) { item.state = "VERIFY_PENDING"; return response(item); }
      if (run.source_snapshot.draftId) {
        await assertReceivedOptionsTransmitted(run.source_snapshot.draftId, item.candidate.options.map(o => o.barcode), payload.manualReceipt === true ? item.goods_key : undefined);
      }
      let dispatched = false;
      try {
        await assertMonthlyEvidenceUnchanged(run.source_snapshot.evidenceVersion, run.source_snapshot);
        const { observed, live: resolvedLive, resolution } = await resolveCurrentGroup(item, payload.observation);
        let live = resolvedLive;
        if (run.source_snapshot.draftId && monthlyLiveProduct(item.candidate, live).saleStatus !== "B") {
          throw new Error("MONTHLY_PRICE_ONSALE_REQUIRED");
        }
        if (!resolution.group || resolution.group !== item.plan.productGroup) throw new Error("MONTHLY_PRICE_GROUP_CHANGED");
        if ((item.plan.groupResolution === "EXACT" || allowDecrease) && resolution.source !== "EXACT") {
          throw new Error("MONTHLY_PRICE_GROUP_CHANGED");
        }
        if (!run.source_snapshot.draftId && item.plan.saleStatusTransition && item.write_index === 0) {
          const status = await ensureMonthlyShoplingSaleStatus(item.goods_key, item.plan.saleStatusTransition.target);
          live = status.rows;
          await auditMonthlyPrice(item, "SALE_STATUS_PREPRICE_READY", {
            before: status.before,
            after: status.after,
            changed: status.changed,
            restoreAfterTransmission: item.plan.saleStatusTransition.restoreAfterTransmission,
          });
        }
        const liveProduct = monthlyLiveProduct(item.candidate, live);
        if (write.kind !== "OPTION_PRICE") assertMonthlyPendingOptionPreimage(item.plan, liveProduct.options);
        const current = write.mallKey ? monthlyMallPrices(observed, write.mallKey) : liveProduct.prices;
        if (assertMonthlyWritePreimage(write, current, write.mallKey ? [] : liveProduct.options, allowDecrease) === "ALREADY_APPLIED") {
          await auditMonthlyPrice(item, "WRITE_ALREADY_MATCHES", { writeIndex: item.write_index, current });
        } else {
          item.state = "WRITING";
          // Both markers must be durable BEFORE the first external side effect.
          await saveMonthlyPriceItem(item);
          await auditMonthlyPrice(item, "WRITE_INTENT", { writeIndex: item.write_index, fingerprint: item.plan.fingerprint, write });
          dispatched = true;
          await writeMonthlyShoplingPrice(item.goods_key, write, allowDecrease, Boolean(run.source_snapshot.draftId && payload.manualReceipt === true));
          await auditMonthlyPrice(item, "WRITE_ACK", { writeIndex: item.write_index });
        }
        item.write_index += 1;
        item.state = item.write_index >= item.plan.writes.length ? "VERIFY_PENDING" : "PREPARED";
        item.error_code = null;
      } catch (error) {
        if (!dispatched && code(error) === "MONTHLY_PRICE_ONSALE_REQUIRED") throw error;
        // A positive API acknowledgement isn't readback; any ambiguous write is
        // frozen. A later click verifies first and never reapplies a percentage.
        item.state = dispatched || item.write_index > 0 || item.state === "WRITING" ? "UNCERTAIN" : "BLOCKED";
        item.error_code = code(error);
      }
    } else if (action === "verify") {
      const unchangedReceipt = run.source_snapshot.draftId && item.state === "HELD" && item.plan?.pricingBasis === "RECEIVED_COST" &&
        item.plan.targets.length > 0 && item.plan.writes.length === 0 && !item.transmission;
      if ((!unchangedReceipt && !["VERIFY_PENDING", "UNCERTAIN", "WRITING"].includes(item.state)) || !item.plan) return response(item);
      try {
        const observed = monthlyValidateObservation(payload.observation, item.goods_key);
        const live = await readMonthlyLiveProduct(item.goods_key);
        monthlyValidateObservation(payload.observation, item.goods_key);
        // Recover only an exact positive readback; unresolved partial writes stay
        // protected from both re-dispatch and cross-month competing jobs.
        verifyMonthlyPricePlan(item.plan, item.candidate, live, observed);
        item.state = "VERIFIED"; item.write_index = item.plan.writes.length; item.error_code = null;
        await auditMonthlyPrice(item, "SHOPLING_READBACK_VERIFIED", { fingerprint: item.plan.fingerprint });
      } catch (error) { item.state = "UNCERTAIN"; item.error_code = code(error); }
    } else if (action === "resendClaim") {
      if (item.state === "RESENDING") return { ...response(item), duplicate: true };
      if (item.state !== "VERIFIED" || !item.plan) throw new Error("MONTHLY_PRICE_VERIFIED_REQUIRED");
      // A refresh may happen long after verification: re-read immediately before
      // issuing a narrowly scoped market transmission capability.
      const observed = monthlyValidateObservation(payload.observation, item.goods_key);
      const live = await readMonthlyLiveProduct(item.goods_key);
      const draftId = run.source_snapshot.draftId;
      if (draftId) {
        await assertReceivedOptionsTransmitted(draftId, item.candidate.options.map(option => option.barcode));
        if (monthlyLiveProduct(item.candidate, live).saleStatus !== "B") throw new Error("MONTHLY_PRICE_ONSALE_REQUIRED");
      }
      monthlyValidateObservation(payload.observation, item.goods_key);
      verifyMonthlyPricePlan(item.plan, item.candidate, live, observed);
      const batchId = payload.batchId === undefined || payload.batchId === null || payload.batchId === "" ? undefined : validId(payload.batchId);
      item.transmission = { token: randomUUID(), fingerprint: item.plan.fingerprint, claimedAt: new Date().toISOString(), ...(batchId ? { batchId } : {}), ...(draftId ? { completionBasis: "SHOPLING_SUBMIT" as const } : {}) };
      item.state = "RESENDING";
      await auditMonthlyPrice(item, "MARKET_TRANSMISSION_INTENT", item.transmission);
      return { ...response(item), duplicate: false };
    } else if (action === "resendReport") {
      const report = monthlyRecord(payload.report);
      if (item.state === "TRANSMITTED") return response(item);
      if (item.state !== "RESENDING" || !item.plan || !item.transmission || report.token !== item.transmission.token || report.fingerprint !== item.transmission.fingerprint || report.goodsKey !== item.goods_key) throw new Error("MONTHLY_PRICE_TRANSMISSION_SCOPE_INVALID");
      const receiptBased = item.transmission.completionBasis === "SHOPLING_SUBMIT";
      const statusTransition = receiptBased ? null : item.plan.saleStatusTransition;
      if (receiptBased && report.state === "SUCCEEDED") {
        const receipts = Array.isArray(report.submitReceipts) ? report.submitReceipts.map(monthlyRecord) : [];
        if (receipts.length !== 2 || item.transmission.batchId && report.batchId !== item.transmission.batchId ||
          !["PRICE", "OPTION"].every(mode => receipts.some(r => r.mode === mode && r.goodsKey === item.goods_key &&
            Number.isSafeInteger(r.popupTabId) && Number(r.popupTabId) > 0 && Number.isSafeInteger(r.frameId) && Number(r.frameId) >= 0 &&
            r.submitInvoked === true && r.footerConfirmed === true)) ||
          receipts[0].popupTabId === receipts[1].popupTabId) throw new Error("MONTHLY_PRICE_SUBMIT_RECEIPT_REQUIRED");
      }
      if (report.relistRequired === true || report.state === "RELIST_REQUIRED") {
        if (statusTransition && report.saleStatusRolledBack === true) {
          const restored = await ensureMonthlyShoplingSaleStatus(item.goods_key, statusTransition.before);
          await auditMonthlyPrice(item, "SALE_STATUS_FAILURE_ROLLBACK", {
            before: restored.before,
            after: restored.after,
            changed: restored.changed,
          });
        }
        item.error_code = "MONTHLY_PRICE_RELIST_REQUIRED";
        await auditMonthlyPrice(item, "MARKET_RELIST_REQUIRED", {
          token: item.transmission.token,
          priceOutcome: String(report.priceOutcome ?? ""),
          optionOutcome: String(report.optionOutcome ?? ""),
          saleStatusRolledBack: report.saleStatusRolledBack === true,
          reason: "A21_THREE_STAGE_RETRY_EXHAUSTED",
        });
      } else if (
        report.state === "SUCCEEDED" &&
        report.priceAndOption === true &&
        (!statusTransition || report.saleStatusActivated === true) &&
        (!statusTransition?.restoreAfterTransmission || report.saleStatusRestored === true)
      ) {
        if (statusTransition?.restoreAfterTransmission) {
          const restored = await ensureMonthlyShoplingSaleStatus(item.goods_key, statusTransition.before);
          await auditMonthlyPrice(item, "SALE_STATUS_RESTORED", {
            before: restored.before,
            after: restored.after,
            changed: restored.changed,
          });
        }
        item.state = "TRANSMITTED";
        item.transmission = { ...item.transmission, finishedAt: new Date().toISOString(), result: receiptBased ? "SHOPLING_PRICE_OPTION_SUBMITTED" : "RESULT_WINDOW_FINISHED_MARKET_CONFIRMATION_PENDING" };
        item.error_code = null;
        await auditMonthlyPrice(item, "TRANSMISSION_WINDOW_FINISHED", { ...item.transmission, marketVerified: false, ...(receiptBased ? { submitReceipts: report.submitReceipts } : {}) });
      } else if (
        ["PARTIAL_FAILURE", "STOPPED", "MISSING"].includes(String(report.state)) ||
        (
          report.state === "SUCCEEDED" &&
          (
            report.priceAndOption !== true ||
            (statusTransition && report.saleStatusActivated !== true) ||
            (statusTransition?.restoreAfterTransmission && report.saleStatusRestored !== true)
          )
        )
      ) {
        if (statusTransition && report.saleStatusRolledBack === true) {
          const restored = await ensureMonthlyShoplingSaleStatus(item.goods_key, statusTransition.before);
          await auditMonthlyPrice(item, "SALE_STATUS_FAILURE_ROLLBACK", {
            before: restored.before,
            after: restored.after,
            changed: restored.changed,
          });
        }
        const reportState = String(report.state);
        if (reportState === "MISSING") {
          item.transmission = { ...item.transmission, result: "BATCH_HISTORY_MISSING" };
        } else if (["PARTIAL_FAILURE", "STOPPED"].includes(reportState)) {
          item.transmission = { ...item.transmission, result: "BATCH_TERMINAL_REVIEW_REQUIRED" };
        }
        item.error_code = "MONTHLY_PRICE_MARKET_RESULT_REVIEW_REQUIRED";
        // Keep the token and state. Do not resend a batch whose delivery is unknown
        // or whose required status -> PRICE -> OPTION evidence is incomplete.
        await auditMonthlyPrice(item, "TRANSMISSION_UNCERTAIN", {
          token: item.transmission.token,
          state: report.state,
          priceAndOption: report.priceAndOption === true,
          saleStatusActivated: report.saleStatusActivated === true,
          saleStatusRestored: report.saleStatusRestored === true,
        });
      }
    } else if (action === "retireDeletedRelist") {
      if (item.state === "TRANSMITTED" && item.transmission?.result === RETIRED_RELIST_RESULT) {
        return response(item);
      }
      if (
        item.state !== "RESENDING" ||
        item.error_code !== "MONTHLY_PRICE_RELIST_REQUIRED" ||
        !item.plan ||
        !item.transmission
      ) {
        throw new Error("MONTHLY_PRICE_RELIST_RETIRE_SCOPE_INVALID");
      }
      if (payload.confirmation !== RETIRE_RELIST_CONFIRMATION) {
        throw new Error("MONTHLY_PRICE_RELIST_RETIRE_CONFIRMATION_REQUIRED");
      }
      const live = await readMonthlyLiveProduct(item.goods_key);
      const deletionEvidence = deletedRelistEvidence(live, item.goods_key);
      if (!deletionEvidence) {
        throw new Error("MONTHLY_PRICE_RELIST_PRODUCT_STILL_EXISTS");
      }
      const finishedAt = new Date().toISOString();
      await auditMonthlyPrice(item, "RELIST_LEGACY_LISTING_RETIRE_CONFIRMED", {
        goodsKey: item.goods_key,
        productName: item.candidate.productName,
        barcodes: item.candidate.options.map((option) => option.barcode),
        previousErrorCode: item.error_code,
        shoplingDeletionEvidence: deletionEvidence.kind,
        shoplingReadbackCount: deletionEvidence.rowCount,
        shoplingSaleStatuses: deletionEvidence.saleStatuses,
        confirmation: RETIRE_RELIST_CONFIRMATION,
        finishedAt,
      });
      item.state = "TRANSMITTED";
      item.error_code = null;
      item.transmission = {
        ...item.transmission,
        finishedAt,
        result: RETIRED_RELIST_RESULT,
      };
    } else throw new Error("MONTHLY_PRICE_ACTION_INVALID");
    return response(item);
  });
}
