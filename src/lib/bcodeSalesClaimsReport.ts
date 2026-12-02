import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  analyticsSchema,
  kstDay,
  monthRange,
  type AnalyticsMonth,
} from "@/lib/bcodeSalesClaims";
import { collectAnalyticsMonth } from "@/lib/bcodeSalesClaimsCollection";
import {
  ShoplingReadClient,
  shoplingReadConfigFromEnv,
} from "@/lib/shopling/shoplingReadClient";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

type Snapshot = { started_at: string; report: AnalyticsMonth };
type Archive = {
  read(): Promise<Snapshot | null>;
  save(row: Snapshot): Promise<void>;
};

function localArchive(folder: string): Archive {
  return {
    async read() {
      const files = await readdir(folder).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        },
      );
      const names = files.filter((n) => n.endsWith(".json")).sort();
      const latest = names.at(-1);
      return latest
        ? (JSON.parse(await readFile(join(folder, latest), "utf8")) as Snapshot)
        : null;
    },
    async save(row) {
      await mkdir(folder, { recursive: true });
      const staging = join(folder, randomUUID() + ".part");
      await writeFile(staging, JSON.stringify(row), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(
        staging,
        join(
          folder,
          row.started_at.replaceAll(":", "-") + "-" + randomUUID() + ".json",
        ),
      );
    },
  };
}

async function archiveFor(account: string, month: string): Promise<Archive> {
  if (process.env.NODE_ENV === "development" && !process.env.VERCEL) {
    return localArchive(
      join(process.cwd(), ".bcode-analytics", account, month),
    );
  }
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("ANALYTICS_ARCHIVE_UNAVAILABLE");
  return {
    async read() {
      const result = await db
        .from("bcode_sales_claims_months")
        .select("started_at,report")
        .eq("account_key", account)
        .eq("month", month)
        .limit(1);
      if (result.error || !Array.isArray(result.data))
        throw new Error("ANALYTICS_ARCHIVE_UNAVAILABLE");
      return (result.data[0] as Snapshot | undefined) ?? null;
    },
    async save(row) {
      const result = await db.rpc("save_bcode_sales_claims_month", {
        p_account: account,
        p_month: month,
        p_started_at: row.started_at,
        p_report: row.report,
      });
      if (result.error) throw new Error("ANALYTICS_ARCHIVE_UNAVAILABLE");
    },
  };
}

export async function readOrCollectMonth(
  archive: Archive,
  month: string,
  now: Date,
  collect: () => Promise<AnalyticsMonth>,
) {
  const today = kstDay(now);
  const range = monthRange(month, today);
  const previous = await archive.read();
  if (previous) {
    const r = previous.report;
    if (r.schema !== analyticsSchema || r.month !== month)
      throw new Error("ANALYTICS_ARCHIVE_INVALID");
    const closedMonth = month < today.slice(0, 7);
    const collectedAfterClose = kstDay(new Date(r.collectedAt)) > range.end;
    // Retain a closed month's last complete snapshot after a six-week claim processing window.
    const mature =
      Date.parse(r.collectedAt) - Date.parse(range.end + "T23:59:59+09:00") >=
      42 * 86400_000;
    const fresh =
      now.valueOf() - Date.parse(previous.started_at) <
      (closedMonth ? 86400_000 : 300_000);
    if (
      r.through === range.end &&
      (!closedMonth || collectedAfterClose) &&
      (fresh || (mature && r.quality.ordersRead + r.quality.claimsRead > 0))
    )
      return r;
  }
  const report = await collect();
  if (
    report.schema !== analyticsSchema ||
    report.month !== month ||
    report.through !== range.end
  )
    throw new Error("ANALYTICS_ARCHIVE_INVALID");
  const latest = await archive.read();
  if (latest && Date.parse(latest.started_at) >= now.valueOf())
    return latest.report;
  if (
    latest &&
    (latest.report.quality.ordersRead > report.quality.ordersRead ||
      latest.report.quality.claimsRead > report.quality.claimsRead)
  )
    throw new Error("ANALYTICS_SOURCE_SHRANK");
  await archive.save({ started_at: now.toISOString(), report });
  const saved = await archive.read();
  if (
    !saved ||
    !(Date.parse(saved.started_at) >= now.valueOf()) ||
    saved.report.month !== month ||
    saved.report.schema !== analyticsSchema
  )
    throw new Error("ANALYTICS_ARCHIVE_UNVERIFIED");
  return saved.report;
}

export function bcodeAnalyticsAccountKey(
  config = shoplingReadConfigFromEnv(process.env),
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        analyticsSchema,
        config.companyId,
        config.loginId,
        config.ordersUrl,
        config.claimsUrl,
        config.productsUrl,
      ]),
    )
    .digest("hex");
}

const inflight = new Map<string, Promise<AnalyticsMonth>>();
export async function loadBcodeSalesClaimsMonth(
  month: string,
  archiveOnly = false,
) {
  const now = new Date();
  const range = monthRange(month, kstDay(now));
  const config = shoplingReadConfigFromEnv(process.env);
  const account = bcodeAnalyticsAccountKey(config);
  if (archiveOnly) {
    const saved = await (await archiveFor(account, month)).read();
    if (!saved) throw new Error("ANALYTICS_ARCHIVE_EMPTY");
    if (saved.report.schema !== analyticsSchema || saved.report.month !== month)
      throw new Error("ANALYTICS_ARCHIVE_INVALID");
    return saved.report;
  }
  const key = account + "/" + range.start + "/" + range.end;
  let task = inflight.get(key);
  if (!task) {
    task = archiveFor(account, month)
      .then((archive) =>
        readOrCollectMonth(archive, month, now, () =>
          collectAnalyticsMonth(new ShoplingReadClient(config), range),
        ),
      )
      .finally(() => inflight.delete(key));
    inflight.set(key, task);
  }
  return task;
}
