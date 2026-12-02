import { monthlyDb } from "./monthlyPriceStore";
import { normalizeInventoryBarcode, requireProductMasterInventoryIdentity } from "./productMasterInventoryIdentity";

export type FixedSellingCost = { barcode: string; product_name: string; unit_cost_krw: number; revision: string };
const table = "commerce_bcode_fixed_selling_costs";
const fields = "barcode,product_name,unit_cost_krw,revision";

export async function readFixedSellingCosts(codes?: string[]) {
  const rows: FixedSellingCost[] = [];
  if (codes?.length === 0) return rows;
  const db = await monthlyDb();
  const batches: (string[] | undefined)[] = [];
  if (codes) {
    const unique = [...new Set(codes)];
    for (let i = 0; i < unique.length; i += 100) batches.push(unique.slice(i, i + 100));
  } else batches.push(undefined);
  for (const batch of batches) {
    for (let offset = 0; ; offset += 500) {
      let query = db.from(table).select(fields).order("barcode");
      if (batch) query = query.in("barcode", batch);
      const { data, error } = await query.range(offset, offset + 499);
      if (error || !Array.isArray(data)) throw new Error("고정 판매원가를 조회하지 못했습니다.");
      rows.push(...data as FixedSellingCost[]);
      if (data.length < 500) break;
    }
  }
  return rows;
}

export async function saveFixedSellingCost(data: Record<string, unknown>) {
  const code = normalizeInventoryBarcode(data.barcode);
  if (!code) throw new Error("등록할 B코드를 확인해 주세요.");
  if (data.action !== "save" && data.action !== "remove") throw new Error("저장 작업을 확인해 주세요.");
  const remove = data.action === "remove";
  const revision = data.revision ?? null;
  if ((remove || revision !== null) && (typeof revision !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(revision)))
    throw new Error("목록을 다시 열어 수정할 B코드를 선택해 주세요.");
  const cost = data.unitCostKrw;
  if (!remove && (typeof cost !== "number" || !Number.isSafeInteger(cost) || cost < 1 || cost > 2147483647))
    throw new Error("개당 판매원가를 원 단위의 양의 정수로 입력해 주세요.");
  let name = "";
  if (!remove) {
    const identity = await requireProductMasterInventoryIdentity(code, "warehouseLocation");
    if (identity.barcode !== code || !identity.productName) throw new Error("상품 마스터에서 B코드와 모델명을 확인해 주세요.");
    name = identity.productName;
  }
  const db = await monthlyDb();
  const { error } = await db.rpc("set_bcode_fixed_selling_cost", {
    p_barcode: code, p_name: name, p_cost: remove ? null : cost, p_remove: remove, p_revision: revision,
  });
  if (error) {
    if (error.message.includes("FIXED_COST_CHANGED")) throw new Error("다른 창에서 설정을 변경했습니다. 목록을 새로고침해 주세요.");
    if (error.message.includes("FIXED_COST_PRICE_JOB_ACTIVE")) throw new Error("이 B코드의 가격 전송이 진행 중입니다. 전송 결과 확인 후 다시 저장해 주세요.");
    throw new Error("판매원가 설정을 저장하지 못했습니다.");
  }
  const [saved] = await readFixedSellingCosts([code]);
  if (remove ? !!saved : saved?.unit_cost_krw !== cost) throw new Error("저장 결과가 바뀌었습니다. 목록을 다시 확인해 주세요.");
  return saved ?? null;
}
