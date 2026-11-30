import { join, resolve } from "node:path";
import { readFile, readdir } from "node:fs/promises";
import { officeInboundSchedule } from "./inbound-schedule.mjs";

const [action, draftId, root, expectedHash] = process.argv.slice(2);
if (
  !["preview", "stage", "locations", "post"].includes(action) ||
  !/^fast-purchase-draft:[a-f0-9]{20}$/.test(draftId) ||
  (["post","locations"].includes(action) && !/^[a-f0-9]{64}$/.test(expectedHash))
)
  throw new Error("INBOUND_COMMAND_INVALID");
const agentRoot = resolve(root);
let configText = "";
for await (const chunk of process.stdin) {
  configText += chunk;
  if (configText.length > 8192) throw new Error("INBOUND_PC_CONFIG");
}
const config = JSON.parse(configText.replace(/^\uFEFF/, ""));
const endpoint =
  "https://commerce-os-ops-center.vercel.app/api/china-order-manager/inbound-voucher";
if (
  config.allowBusiness !== true ||
  config.endpoint !==
    "https://commerce-os-ops-center.vercel.app/api/mobile-work-center" ||
  !/^[A-Za-z0-9_-]{43,128}$/.test(config.agentToken)
)
  throw new Error("INBOUND_PC_CONFIG");
async function api(action, data = {}) {
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(310000),
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + config.agentToken,
    },
    body: JSON.stringify({ action, draftId, ...data }),
  });
  const body = await response.json();
  if (!response.ok || !body.ok)
    throw new Error(body.code || "INBOUND_HTTP_" + response.status);
  return body;
}
try {
  if (["post","locations"].includes(action))
    console.log(JSON.stringify(await api(action, { hash: expectedHash })));
  else {
    const context = await api("context");
    const reviewDir =
      process.env.COMMERCE_OS_PAYMENT_REVIEW_DIR ||
      join(
        process.env.LOCALAPPDATA,
        "Commerce OS",
        "WorldFirst",
        "payment-reviews",
      );
    const dir = join(reviewDir, draftId.replace(":", "-")),
      taobao = [];
    for (const name of await readdir(dir)) {
      if (!name.endsWith("_타오바오_옵션별_매입원가.json")) continue;
      const manual = JSON.parse(
        (await readFile(join(dir, name), "utf8")).replace(/^\uFEFF/, ""),
      );
      if (
        manual.draftId !== draftId ||
        taobao.some((r) => r.orderNo === manual.orderNo)
      )
        throw new Error("INBOUND_MANUAL_SCOPE");
      taobao.push(manual);
    }
    const schedule = await officeInboundSchedule(context, {
      agentRoot,
      reviewDir,
      dataDir:
        process.env.COMMERCE_OS_LOCAL_AGENT_DATA_DIR || join(agentRoot, "data"),
      taobao,
    });
    console.log(JSON.stringify(await api(action, { schedule })));
  }
} catch (error) {
  console.error(
    JSON.stringify({
      ok: false,
      code: /^[A-Z0-9_:]+$/.test(error.message)
        ? error.message
        : "INBOUND_SOURCE_UNAVAILABLE",
    }),
  );
  process.exitCode = 1;
}
