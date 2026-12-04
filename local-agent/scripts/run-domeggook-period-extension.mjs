import {
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config.mjs";
import {
  createDomeggookSubmissionGuard, domeggookFailureReceipt, runDomeggookPeriodExtension,
} from "../src/domeggook-period-extension.mjs";
import {
  persistDomeggookHistory,
  syncDomeggookCloudHistory,
} from "../src/domeggook-period-extension-history.mjs";

function parseArgs(argv) {
  const flags = {
    execute: false,
    accountId: "",
    password: process.env.DOMEGGOOK_PASSWORD || "",
    extensionDays: 90,
    maxItems: 50,
    timeoutMs: 20_000,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--execute") flags.execute = true;
    else if (value === "--dry-run") flags.execute = false;
    else if (value === "--account-id") flags.accountId = String(argv[++index] || "").trim();
    else if (value === "--days") flags.extensionDays = Number(argv[++index]);
    else if (value === "--max-items") flags.maxItems = Number(argv[++index]);
    else if (value === "--timeout-ms") flags.timeoutMs = Number(argv[++index]);
    else if (value === "--startup-failure") flags.startupFailure = argv[++index];
  }
  return flags;
}

function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

function acquireLock(path) {
  mkdirSync(dirname(path), { recursive: true });
  try {
    return openSync(path, "wx");
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const ageMs = Date.now() - statSync(path).mtimeMs;
    if (ageMs <= 2 * 60 * 60 * 1_000) {
      const locked = new Error("도매꾹 기간연장 작업이 이미 실행 중입니다.");
      locked.code = "DOMEGGOOK_RUN_ALREADY_ACTIVE";
      throw locked;
    }
    // Serialize stale-lock recovery so another contender cannot remove a newly acquired lock.
    const recoveryPath = `${path}.recovery`;
    const recovery = openSync(recoveryPath, "wx");
    try {
      if (Date.now() - statSync(path).mtimeMs <= 2 * 60 * 60 * 1_000) {
        throw Object.assign(new Error("도매꾹 기간연장 작업이 이미 실행 중입니다."), { code: "DOMEGGOOK_RUN_ALREADY_ACTIVE" });
      }
      rmSync(path);
      return openSync(path, "wx");
    } finally {
      closeSync(recovery);
      rmSync(recoveryPath);
    }
  }
}

const config = loadConfig();
const flags = parseArgs(process.argv.slice(2));
const accountKey = /^[A-Za-z0-9._-]{3,50}$/.test(flags.accountId) ? flags.accountId : "default";
const stateDir = join(config.dataDir, "domeggook-period-extension", accountKey);
const receiptPath = join(stateDir, "latest.json");
const lockPath = join(stateDir, "run.lock");
let lockHandle;
const runStartedAt = new Date().toISOString();
const progress = { stage: "계정 실행 잠금" };

async function persistAndSync(receipt) {
  const normalized = {
    ...receipt,
    accountId: accountKey,
    startedAt: receipt.startedAt || runStartedAt,
  };
  writeJsonAtomic(receiptPath, normalized);
  persistDomeggookHistory(config, accountKey, normalized);
  const cloudSync = await syncDomeggookCloudHistory(config, accountKey, normalized);
  if (!cloudSync.ok && !cloudSync.skipped) {
    console.error(JSON.stringify({
      event: "domeggook_period_extension_cloud_sync_failed",
      accountId: accountKey,
      reason: cloudSync.reason,
    }));
  }
  return normalized;
}

try {
  lockHandle = acquireLock(lockPath);
  if (flags.startupFailure) {
    progress.stage = flags.startupFailure === "credential" ? "예약 자격증명 준비" : "전용 Chrome 시작";
    throw Object.assign(new Error("예약 실행 준비를 마치지 못했습니다."), { code: "DOMEGGOOK_STARTUP_FAILED" });
  }
  progress.stage = "전용 Chrome 연결";
  const submissionGuard = createDomeggookSubmissionGuard(join(stateDir, "pending-submit.json"), accountKey);
  const quantityGuard = createDomeggookSubmissionGuard(join(stateDir, "pending-quantity.json"), accountKey);
  const lowStockGuard = createDomeggookSubmissionGuard(join(stateDir, "pending-low-stock.json"), accountKey);
  const optionGuard = createDomeggookSubmissionGuard(join(stateDir, "pending-option-stock.json"), accountKey);
  function checkpoint() {
    const interrupted = new Error("최종 기록 전 실행이 중단되었습니다. 확인된 상품 수는 보존됩니다.");
    const partial = domeggookFailureReceipt(interrupted, progress, "execute", runStartedAt);
    persistDomeggookHistory(config, accountKey, { ...partial, accountId: accountKey });
  }
  const result = await runDomeggookPeriodExtension(config, {
    ...flags, progress, submissionGuard, quantityGuard, lowStockGuard, optionGuard, monitorLowStock: true, onVerified: checkpoint,
  });
  result.startedAt = runStartedAt;
  progress.stage = "실행 결과 기록";
  const receipt = await persistAndSync(result);
  console.log(JSON.stringify({ event: "domeggook_period_extension", ...receipt }, null, 2));
} catch (error) {
  const failure = domeggookFailureReceipt(error, progress, flags.execute ? "execute" : "dry-run", runStartedAt);
  // A rejected concurrent caller must not replace the active run's latest receipt.
  let receipt;
  if (lockHandle === undefined) {
    receipt = { ...failure, accountId: accountKey };
    persistDomeggookHistory(config, accountKey, receipt);
  } else {
    receipt = await persistAndSync(failure);
  }
  console.error(JSON.stringify({ event: "domeggook_period_extension_failed", ...receipt }, null, 2));
  process.exitCode = 1;
} finally {
  if (lockHandle !== undefined) {
    closeSync(lockHandle);
    rmSync(lockPath, { force: true });
  }
}
