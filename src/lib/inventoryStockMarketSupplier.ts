import type { StorefrontObservation as Result } from "./receiptMarketObservation";

// Direct vendor reference reads only. A Shopling login or an unrelated marketplace account
// must never be supplied as an API credential. Never log responses containing vendor data.
const reference = "https://data.domesin.com/API/v11/vender_reference.php";
export async function readSupplierStatus(result: Result): Promise<Result> {
  const l = result.link,
    id = process.env.DOMESIN_SUPPLIER_ID?.trim(),
    key = process.env.DOMESIN_SUPPLIER_API_KEY?.trim();
  if (
    !id ||
    !key ||
    id !== l.account ||
    l.mall !== "SMALL_00190" ||
    !/^[1-9]\d{4,11}$/.test(l.code) ||
    !result.supplier ||
    !/^TV\d+$/.test(result.supplier) ||
    !["selling", "ended"].includes(result.listing ?? "")
  )
    return result;
  const code = "TS1" + l.code;
  const unknown = (msg: string, holdMarket = false): Result => ({
    ...result,
    holdMarket,
    reason: result.reason + " · " + msg,
  });
  const signal = AbortSignal.timeout(9000);
  async function read(action: "vender_info" | "item_list") {
    const res = await fetch(reference, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        m_id: id,
        api_key: key,
        action,
        ...(action === "item_list" ? { search: code, page: 1, rows: 10 } : {}),
      }),
    });
    if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("application/json")) {
      await res.body?.cancel();
      throw Error("SUPPLIER_UNAVAILABLE");
    }
    const reader = res.body.getReader(),
      decoder = new TextDecoder();
    let raw = "",
      size = 0;
    while (true) {
      const v = await reader.read();
      if (v.done) break;
      size += v.value.length;
      if (size > 128000) {
        await reader.cancel();
        throw Error("SUPPLIER_RESPONSE");
      }
      raw += decoder.decode(v.value, { stream: true });
    }
    const body = JSON.parse(raw + decoder.decode());
    if (body?.code !== "0000") throw Error("SUPPLIER_RESPONSE");
    return body;
  }
  try {
    const who = (await read("vender_info")).vender_info;
    if (who?.m_id !== id || who.m_code !== result.supplier) return unknown("공급사 계정 불일치", true);
    const data = await read("item_list");
    const item = data?.list?.[0];
    if (
      !Array.isArray(data?.list) ||
      data.list.length !== 1 ||
      data.total_count !== 1 ||
      item?.icode !== code ||
      String(item.iid) !== l.code ||
      ![0, 1, 2].includes(item.status) ||
      ["판매중", "품절", "단종"][item.status] !== item.status_text
    )
      return unknown("공급사 목록의 단일 상품·상태 대조 필요");
    const supplierStatus = (["selling", "sold", "ended"] as const)[item.status as 0 | 1 | 2];
    const verified = {
      ...result,
      supplierStatus,
      checkedAt: new Date().toISOString(),
      reason: result.reason + " · 공급사 " + item.status_text,
    };
    if ((supplierStatus === "selling") !== (result.listing === "selling"))
      return { ...verified, listing: "disputed", reason: verified.reason + " · 공급사와 공개 검색 불일치" };
    if (supplierStatus === "ended") return verified;
    return {
      ...verified,
      state: "observed",
      onSale: item.status === 0,
      ...(item.status === 1 ? { soldOut: true } : {}),
    };
  } catch {
    return unknown("공급사 조회 중단 · 인증 또는 응답 확인 필요", true);
  }
}
