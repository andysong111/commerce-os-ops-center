import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getMarketsForProductGroup } from "./productGroupMarketRegistry.ts";

export const registrationTargets = {
  wholesale1: { profile: "도매1", mall: "SMALL_00177", basic: "13253", shipping: "9373", prefix: "DM1" },
  retail1: { profile: "소매1", mall: "SMALL_00019", basic: "12911", shipping: "9276", prefix: "SM1" },
};

export function registrationMarket(group: keyof typeof registrationTargets) {
  const target = registrationTargets[group];
  const markets = getMarketsForProductGroup(target.profile);
  const matches = markets.filter(m => m.mallKey === target.mall);
  if (matches.length !== 1 || !matches[0].accountIdLabel ||
    new Set(markets.map(m => m.mallKey)).size !== markets.length) {
    throw new Error("샵플링 등록 대상 중복 또는 누락");
  }
  return { ...target, ...matches[0] };
}

// Do not put raw seller logins in the downloadable extension.
export async function retailWorkerSource() {
  return readFile(path.join(process.cwd(), "public/shopling-market-sender-v0337/retail-readback.js"), "utf8");
}

export async function registrationGuardSource() {
  const digest = (value: string) => createHash("sha256")
    .update(value.normalize("NFKC").replace(/\s+/g, "")).digest("hex");
  const rules = (["wholesale1", "retail1", "retail2"] as const).map(group => {
    const { profile, mall, basic, shipping, prefix } = group === "retail2"
      ? { profile: "소매2", mall: "SMALL_00194", basic: "", shipping: "", prefix: "SM2" }
      : registrationMarket(group);
    const rows = getMarketsForProductGroup(profile).map(m => {
      const aliases = [m.accountIdLabel];
      if (m.mallKey === "SMALL_00101" && m.accountIdLabel.includes("navercom"))
        aliases.push(m.accountIdLabel.replace("navercom", "naver.com"));
      const names = [m.marketName];
      if (m.mallKey === "SMALL_00019") names.push("신세계몰", "SSG");
      return { key: m.mallKey, names, accounts: aliases.map(digest) };
    });
    if (group.startsWith("retail") && (new Set(rows.map(row => row.key)).size !== rows.length ||
        ["SMALL_00194", "SMALL_00012"].some(key => !rows.some(row => row.key === key)))) {
      throw new Error("소매 전송 대상 쿠팡·토스 계정 확인 필요");
    }
    return [profile, { mall, basic, shipping, prefix, group, rows }];
  });
  const guard = await readFile(path.join(process.cwd(), "public/shopling-market-sender-v0337/registration-coverage.js"), "utf8");
  return guard.replace("/*__MARKET_RULES__*/{}", () => JSON.stringify(Object.fromEntries(rules))) + "\n";
}
